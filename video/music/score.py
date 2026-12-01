"""Cue-driven music scorer for the durable-agent videos.

Renders an original electronic track (kick, hats, pumped saw bass, pluck
motif, pads, FX) entirely from numpy/scipy synthesis, laid out against a cue
file of named moments in seconds. Same arc for every video:

  hook -> build -> boundary -> charging -> KILL (impact, tape-stop, drone)
  -> restart (riser, replay blips) -> drop as live charges land
  -> summary breakdown -> wc_l resolve hit -> end card chord ring-out.

Usage:
  py score.py cues.json -o out.wav [--bpm 124] [--lufs -14] [--tp -1.5]

Cue file:
  {"bpm": 124, "duration": 45.0, "cues": {"opener_start": 0, "kill": 20.1, ...}}

Known cue keys (only kill and restart_banner are required; duration may be
given as "duration" or cues.video_end):
  opener_start, prompt_shown, first_linux_call, charging_call_start,
  charge_1, charge_2, kill, restart_banner, replay_1, replay_2,
  charge_3, charge_4, charge_5, summary, wc_l, end_card_start, video_end
"""

import argparse
import json
import math
import sys

import numpy as np
from scipy import signal
from scipy.io import wavfile
from scipy.ndimage import minimum_filter1d, uniform_filter1d

SR = 48000
RNG = np.random.default_rng(7)


# ---------------------------------------------------------------- utilities

def mtof(m):
    return 440.0 * 2.0 ** ((m - 69) / 12.0)


_SOS = {}


def sos(kind, fc, order=2):
    key = (kind, tuple(np.atleast_1d(np.round(fc, 1))), order)
    if key not in _SOS:
        fc = np.clip(fc, 10, SR * 0.45)
        _SOS[key] = signal.butter(order, fc, kind, fs=SR, output="sos")
    return _SOS[key]


def filt(x, kind, fc, order=2):
    return signal.sosfilt(sos(kind, fc, order), x, axis=0)


def tarr(n):
    return np.arange(n) / SR


def ns(sec):
    return max(1, int(round(sec * SR)))


def saw(freq, n, phase=None):
    """Band-limited (polyBLEP) saw. freq: scalar or per-sample array."""
    dt = np.broadcast_to(np.asarray(freq, dtype=float) / SR, (n,))
    p0 = RNG.random() if phase is None else phase
    ph = (p0 + np.cumsum(dt)) % 1.0
    y = 2.0 * ph - 1.0
    m = ph < dt
    x = ph[m] / dt[m]
    y[m] -= 2 * x - x * x - 1
    m = ph > 1 - dt
    x = (ph[m] - 1) / dt[m]
    y[m] -= x * x + 2 * x + 1
    return y


def noise(n):
    return RNG.standard_normal(n)


def place(buf, t, sig, gain=1.0, pan=0.0):
    """Mix mono (pan -1..1) or stereo sig into buf at time t."""
    i = int(round(t * SR))
    if sig.ndim == 1:
        a = (pan + 1) * math.pi / 4
        sig = np.stack([sig * math.cos(a), sig * math.sin(a)], axis=1) * math.sqrt(2)
    j0, j1 = max(i, 0), min(i + len(sig), len(buf))
    if j1 <= j0:
        return
    buf[j0:j1] += gain * sig[j0 - i:j1 - i]


def fade_tail(x, sec):
    n = min(len(x), ns(sec))
    x[-n:] *= np.linspace(1, 0, n)[:, None] if x.ndim == 2 else np.linspace(1, 0, n)
    return x


# ------------------------------------------------------------------ voices

def kick(level=1.0, f0=170.0, f1=46.0, decay=0.33, dur=0.5):
    n = ns(dur)
    t = tarr(n)
    f = f1 + (f0 - f1) * np.exp(-t / 0.028)
    y = np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t / decay)
    y *= np.minimum(1, t / 0.001)
    y = np.tanh(1.8 * y) / np.tanh(1.8)
    click = filt(noise(n), "high", 2500) * np.exp(-t / 0.0025) * 0.25
    return fade_tail(level * (y + click), 0.05)


def hat(decay=0.028, dur=0.12, fc=8000):
    n = ns(dur)
    y = filt(noise(n), "high", fc, 4) * np.exp(-tarr(n) / decay)
    return fade_tail(y, 0.01)


def clap(dur=0.4):
    n = ns(dur)
    t = tarr(n)
    nz = filt(noise(n), "bandpass", [900, 3200], 2)
    env = sum(np.where(t >= o, np.exp(-(t - o) / 0.004), 0) for o in (0, 0.011, 0.022))
    env = env + np.where(t >= 0.03, np.exp(-(t - 0.03) / 0.11), 0) * 0.9
    return fade_tail(nz * env * 0.8, 0.05)


def snare(dur=0.25):
    n = ns(dur)
    t = tarr(n)
    body = np.sin(2 * np.pi * (180 + 60 * np.exp(-t / 0.01)) * t) * np.exp(-t / 0.05)
    nz = filt(noise(n), "bandpass", [1200, 7000]) * np.exp(-t / 0.07)
    return fade_tail(0.5 * body + 0.7 * nz, 0.03)


def crash(dur=2.2, decay=0.7):
    n = ns(dur)
    t = tarr(n)
    out = np.zeros((n, 2))
    for c in range(2):
        nz = filt(noise(n), "high", 3500, 2) + 0.4 * filt(noise(n), "bandpass", [5000, 9000])
        out[:, c] = nz * np.exp(-t / decay) * np.minimum(1, t / 0.002)
    return fade_tail(out * 0.35, 0.2)


def bass_note(midi, dur, cutoff):
    n = ns(dur + 0.04)
    t = tarr(n)
    f = mtof(midi)
    osc = saw(f * 1.004, n) + saw(f * 0.996, n) + 0.9 * np.sin(2 * np.pi * f * t)
    bright = filt(osc, "low", cutoff * 3.0)
    dark = filt(osc, "low", cutoff)
    e = np.exp(-t / 0.045)
    y = bright * e + dark * (1 - e)
    amp = np.minimum(1, t / 0.003) * np.where(t < dur, 1, np.exp(-(t - dur) / 0.012))
    return np.tanh(1.3 * y * amp) * 0.8


def pluck(midi, gate=0.11, decay=0.22, bright_hz=6500, dark_hz=1100):
    tail = decay * 2.5
    n = ns(gate + tail)
    t = tarr(n)
    f = mtof(midi)
    osc = saw(f * 1.003, n) + saw(f * 0.997, n) + 0.35 * np.sin(2 * np.pi * 2 * f * t)
    e = np.exp(-t / 0.05)
    y = filt(osc, "low", bright_hz) * e + filt(osc, "low", dark_hz) * (1 - e)
    amp = np.minimum(1, t / 0.002) * np.exp(-t / decay)
    amp *= np.where(t < gate, 1, np.exp(-(t - gate) / 0.06))
    return fade_tail(y * amp * 0.5, 0.02)


def pad(midis, dur, cutoff=1800, attack=0.25, release=0.5):
    n = ns(dur + release)
    t = tarr(n)
    out = np.zeros((n, 2))
    for m in midis:
        f = mtof(m)
        for c in range(2):
            for d in (-9, 0, 8):
                out[:, c] += saw(f * 2 ** ((d + (3 if c else -3)) / 1200), n)
    out = filt(out, "low", cutoff, 2)
    env = np.minimum(1, t / attack) * np.where(t < dur, 1, np.exp(-(t - dur) / (release / 4)))
    out *= env[:, None]
    return out / (3 * len(midis)) * 1.6


def supersaw(midis, decay=1.2, dur=None, cutoff=5000):
    dur = dur or decay * 4
    n = ns(dur)
    t = tarr(n)
    out = np.zeros((n, 2))
    for m in midis:
        f = mtof(m)
        for k, d in enumerate((-22, -13, -5, 0, 6, 14, 21)):
            c = k % 2
            out[:, c] += saw(f * 2 ** (d / 1200), n)
            out[:, 1 - c] += 0.5 * saw(f * 2 ** (-d / 1200), n)
    out = filt(out, "low", cutoff, 2)
    env = np.minimum(1, t / 0.003) * np.exp(-t / decay)
    out *= env[:, None]
    return fade_tail(out / (5 * len(midis)), 0.2)


def bell(midi, decay=1.4, dur=None):
    dur = dur or decay * 4
    n = ns(dur)
    t = tarr(n)
    f = mtof(midi)
    idx = 1.8 * np.exp(-t / 0.25)
    y = np.sin(2 * np.pi * f * t + idx * np.sin(2 * np.pi * f * 3.5 * t))
    y += 0.3 * np.sin(2 * np.pi * f * 2.76 * t) * np.exp(-t / (decay / 3))
    return fade_tail(y * np.exp(-t / decay) * np.minimum(1, t / 0.002) * 0.4, 0.1)


def blip(midi, dur=0.09, chirp=0.0, square=True):
    n = ns(dur + 0.05)
    t = tarr(n)
    f = mtof(midi) * 2 ** (chirp * t / dur)
    ph = 2 * np.pi * np.cumsum(f) / SR
    y = np.tanh(3 * np.sin(ph)) if square else np.sin(ph)
    y = filt(y, "low", 7000)
    return fade_tail(y * np.exp(-t / (dur / 2.5)) * np.minimum(1, t / 0.001) * 0.5, 0.02)


def sub_boom(dur=2.0, f_end=36.0, decay=0.5):
    n = ns(dur)
    t = tarr(n)
    f = f_end + 60 * np.exp(-t / 0.22)
    y = np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t / decay)
    y = np.tanh(2.2 * y) * np.minimum(1, t / 0.0015)
    thump = filt(noise(n), "low", 160) * np.exp(-t / 0.08) * 1.5
    crack = filt(noise(n), "bandpass", [300, 7000]) * np.exp(-t / 0.06) * 0.6
    return fade_tail(y + thump + crack, 0.3)


def tv_filter(x, cutoffs, kind="low", hop=1024):
    """Time-varying filter by overlap-add of statically filtered frames."""
    n = len(x)
    win = np.hanning(2 * hop + 1)[:-1]
    out = np.zeros(n + 3 * hop)
    xp = np.concatenate([np.zeros(hop), x, np.zeros(2 * hop)])
    for s in range(0, n + hop, hop):
        fc = float(cutoffs[min(n - 1, max(0, s - hop))])
        seg = xp[s:s + 2 * hop]
        pre = xp[max(0, s - 4 * hop):s]
        y = filt(np.concatenate([pre, seg]), kind, fc)[len(pre):]
        out[s:s + 2 * hop] += y * win
    return out[hop:hop + n]


def riser(dur):
    n = ns(dur)
    t = tarr(n)
    x = t / dur
    nz = tv_filter(noise(n), 250 * (9000 / 250) ** x, "low")
    f = mtof(45) * 2 ** (24 * x ** 1.6 / 12)
    tone = tv_filter(saw(f, n) + saw(f * 1.01, n), 300 * (6000 / 300) ** x, "low")
    y = (0.6 * nz + 0.35 * tone) * x ** 2.2
    return y


def swell(dur):
    n = ns(dur)
    t = tarr(n)
    out = np.stack([filt(noise(n), "high", 4000), filt(noise(n), "high", 4000)], axis=1)
    return out * ((t / dur) ** 3)[:, None] * 0.3


def drone(dur):
    n = ns(dur)
    t = tarr(n)
    f = mtof(33)
    y = 0.8 * np.sin(2 * np.pi * f * t) + 0.4 * filt(saw(f, n) + saw(f * 1.5 * 1.002, n), "low", 220)
    y *= 0.75 + 0.25 * np.sin(2 * np.pi * 0.7 * t)
    return y


# ------------------------------------------------------------------- effects

def make_ir(rt60=2.0, pre=0.015):
    n = ns(rt60 * 1.3)
    t = tarr(n)
    ir = np.zeros((n, 2))
    for c in range(2):
        nz = noise(n) * np.exp(-6.91 * t / rt60)
        ir[:, c] = 0.6 * filt(nz, "low", 7000) + 0.4 * filt(nz, "low", 2500)
    ir = np.concatenate([np.zeros((ns(pre), 2)), ir])
    return ir / np.sqrt(np.sum(ir ** 2) / 2)


IR = None


def reverb(x, wet):
    global IR
    if IR is None:
        IR = make_ir()
    out = np.zeros_like(x)
    for c in range(2):
        out[:, c] = signal.fftconvolve(x[:, c], IR[:, c])[:len(x)]
    return x + wet * out


def pingpong(x, delay, fb=0.38, taps=6):
    out = x.copy()
    d = ns(delay)
    mono = filt(x.mean(axis=1), "low", 4000)
    mono = filt(mono, "high", 300)
    for k in range(1, taps + 1):
        c = (k - 1) % 2
        if k * d >= len(x):
            break
        out[k * d:, c] += (fb ** k) * mono[:-k * d]
    return out


# ------------------------------------------------------------------- harmony

# (pad voicing, bass midi, lead chord tones from octave 4 upward)
CH = {
    "Am": ([57, 60, 64, 69], 33, [69, 72, 76, 81, 84, 88]),
    "F":  ([53, 57, 60, 65], 29, [65, 69, 72, 77, 81, 84]),
    "Dm": ([50, 53, 57, 62], 38, [62, 65, 69, 74, 77, 81]),
    "E":  ([52, 56, 59, 64], 40, [64, 68, 71, 76, 80, 83]),
    "C":  ([55, 60, 64, 67], 36, [67, 72, 76, 79, 84, 88]),
    "G":  ([55, 59, 62, 67], 31, [67, 71, 74, 79, 83, 86]),
}
PROG_MAIN = ["Am", "F", "Dm", "E"]
PROG_LIFT = ["Am", "F", "C", "G"]

# 2-bar motif: step -> chord tone index
MOTIF = [
    {0: 3, 2: 2, 3: 3, 6: 4, 8: 3, 10: 2, 11: 1, 14: 2},
    {0: 3, 2: 2, 3: 3, 6: 5, 8: 4, 11: 3, 12: 2, 14: 1},
]
ARP = [0, 2, 3, 4, 3, 2, 0, 2]

LAYERS = {
    #            kick  hats    ohat clap bass cutoff lead arp  pad
    "intro":    (1.0, "8off", 0.0, 0.0, 1.0, 520, 0.9, 0.0, 0.55),
    "build":    (1.0, "16",   0.0, 1.0, 1.0, 800, 1.0, 0.0, 0.8),
    "boundary": (1.0, "16",   1.0, 1.0, 1.0, 1100, 1.0, 0.0, 1.0),
    "charging": (1.0, "16",   1.0, 1.0, 1.0, 1500, 1.0, 1.0, 1.0),
    "drop":     (1.0, "16",   1.0, 1.0, 1.0, 1800, 1.0, 1.0, 1.0),
    "break":    (0.0, "8off", 0.0, 0.0, 0.9, 380, 0.5, 0.0, 1.0),
    "proof":    (1.0, "16",   1.0, 1.0, 1.0, 1300, 1.0, 0.0, 1.0),
    "outro":    (1.0, "8off", 0.0, 1.0, 1.0, 900, 1.0, 0.0, 1.0),
}

GAIN = dict(kick=0.8, bass=0.30, hat=0.09, ohat=0.07, clap=0.20, lead=0.20,
            arp=0.07, pad=0.11, tick=0.22, blip=0.12)


# ---------------------------------------------------------------------- plan

class Plan:
    def __init__(self, data, bpm=None):
        cues = dict(data.get("cues", data))
        self.dur = float(data.get("duration") or cues.get("video_end"))
        self.bpm = float(bpm or data.get("bpm", 124))
        self.beat = 60.0 / self.bpm
        self.step = self.beat / 4
        self.bar = self.beat * 4
        g = lambda k, d=None: float(cues[k]) if cues.get(k) is not None else d
        for k in ("kill", "restart_banner"):
            if g(k) is None:
                sys.exit(f"cue file is missing required cue '{k}'")
        self.t0 = g("opener_start", 0.0)
        self.kill = g("kill")
        self.restart = g("restart_banner")
        self.pre_charges = [g(k) for k in ("charge_1", "charge_2") if g(k) is not None]
        self.replays = [g(k) for k in ("replay_1", "replay_2") if g(k) is not None]
        self.live = [g(k) for k in ("charge_3", "charge_4", "charge_5") if g(k) is not None]
        first_live = self.live[0] if self.live else self.restart + 2 * self.bar

        # Drop: latest bar line between restart+1s and the first live charge,
        # else latest beat, else the charge itself.
        lo, hi = self.restart + 1.0, first_live + 0.05
        self.drop = self._latest_grid(lo, hi, self.bar) or self._latest_grid(lo, hi, self.beat) or first_live
        self.riser_start = max(self.restart, self.drop - 2 * self.bar)

        self.summary = g("summary")
        self.wc_l = g("wc_l")
        if self.wc_l is not None:
            self.wc_l = self.snap(self.wc_l)
        ecs = g("end_card_start", self.dur - 4.0)
        self.final = self.snap(ecs)
        if self.dur - self.final < 1.5:
            self.final = self.dur - 1.5

        bounds = [
            (self.t0, "intro"),
            (g("prompt_shown"), "build"),
            (g("first_linux_call"), "boundary"),
            (g("charging_call_start"), "charging"),
            (self.kill, "dead"),
            (self.restart, "reboot"),
            (self.riser_start, "riser"),
            (self.drop, "drop"),
            (self.summary, "break"),
            (self.wc_l, "proof"),
            (ecs if ecs < self.final else None, "outro"),
            (self.final, "ring"),
        ]
        self.bounds = sorted([(t, s) for t, s in bounds if t is not None], key=lambda x: x[0])
        self.events = []

    def _latest_grid(self, lo, hi, unit):
        k = math.floor((hi + 1e-6) / unit)
        t = k * unit
        return t if t >= lo else None

    def snap(self, t, tol=0.07):
        s = round(t / self.step) * self.step
        return s if abs(s - t) <= tol else t

    def section(self, t):
        cur = "pre"
        for b, s in self.bounds:
            if t + 1e-9 >= b:
                cur = s
        return cur

    def log(self, t, what):
        self.events.append((t, what))

    def chord(self, t, sec):
        bar_i = math.floor((t + 1e-9) / self.bar)
        if sec == "break":
            return "E"
        if sec in ("proof", "outro") and self.wc_l is not None:
            return PROG_LIFT[(bar_i - math.floor(self.wc_l / self.bar)) % 4]
        if sec in ("drop",):
            return PROG_MAIN[(bar_i - round(self.drop / self.bar)) % 4]
        return PROG_MAIN[bar_i % 4]


# ------------------------------------------------------------------- render

def render_groove(plan, t_from, t_to, ghost_after=None, ghost_as="charging"):
    """Render the rhythmic/harmonic bed for steps in [t_from, t_to)."""
    N = ns(plan.dur) + SR * 3
    drums = np.zeros((N, 2))
    bass = np.zeros((N, 2))
    lead = np.zeros((N, 2))
    arp = np.zeros((N, 2))
    pads = np.zeros((N, 2))
    sc = np.ones(N)
    sc_curve = 1 - 0.82 * (1 - np.minimum(tarr(ns(plan.beat)) / (plan.beat * 0.55), 1)) ** 2

    k0 = math.ceil((t_from - 1e-9) / plan.step)
    k1 = math.ceil((t_to - 1e-9) / plan.step)
    def sec_at(t):
        if ghost_after is not None and t >= ghost_after:
            return ghost_as
        return plan.section(t)

    for k in range(k0, k1):
        t = k * plan.step
        sec = sec_at(t)
        if sec not in LAYERS:
            continue
        kk, hats, ohat, clp, bs, cut, ld, ar, pd = LAYERS[sec]
        s = k % 16
        bar_i = k // 16
        name = plan.chord(t, sec)
        pv, broot, tones = CH[name]
        if sec == "charging" and plan.kill > t:
            # Filter climbs through the charging section.
            a = plan.bounds_time("charging")
            cut = cut * (1 + 0.8 * (t - a) / max(0.5, plan.kill - a))

        if kk and s % 4 == 0:
            place(drums, t, kick(), GAIN["kick"] * kk)
            i = ns(t)
            seg = sc[i:i + len(sc_curve)]
            seg[:] = np.minimum(seg, sc_curve[:len(seg)])
        if hats == "16" or (hats == "8off" and s % 4 == 2):
            acc = 1.0 if s % 4 == 2 else 0.55
            place(drums, t, hat(), GAIN["hat"] * acc, pan=0.25 if s % 2 else -0.15)
        if ohat and s % 4 == 2 and s in (6, 14):
            place(drums, t, hat(decay=0.12, dur=0.35, fc=6500), GAIN["ohat"] * ohat, pan=0.3)
        if clp and s in (4, 12):
            place(drums, t, clap(), GAIN["clap"] * clp)
        if bs and s % 4 != 0:
            vel = 1.0 if s % 4 == 2 else 0.8
            place(bass, t, bass_note(broot, plan.step * 0.85, cut), GAIN["bass"] * bs * vel)
        if ld:
            m = MOTIF[bar_i % 2]
            if s in m:
                place(lead, t, pluck(tones[m[s]]), GAIN["lead"] * ld, pan=0.0)
        if ar:
            place(arp, t, pluck(tones[ARP[s % 8]] + 12, gate=0.05, decay=0.08, bright_hz=9000, dark_hz=2500),
                  GAIN["arp"] * ar, pan=-0.5 if s % 2 else 0.5)
        prev_t = t - plan.step
        if pd and (k == k0 or s == 0 or sec_at(prev_t) != sec or plan.chord(prev_t, sec_at(prev_t)) != name):
            e = k + 1
            while e < k1 and e % 16 and sec_at(e * plan.step) == sec and plan.chord(e * plan.step, sec) == name:
                e += 1
            cutoff = 1300 + 900 * pd
            place(pads, t, pad(pv, max(0.2, e * plan.step - t), cutoff=cutoff), GAIN["pad"] * pd)

    bass *= sc[:, None]
    pads *= (0.45 + 0.55 * sc)[:, None]
    lead = pingpong(lead, plan.beat * 0.75)
    lead *= (0.75 + 0.25 * sc)[:, None]
    arp *= (0.6 + 0.4 * sc)[:, None]
    wet = reverb(lead * 0.6 + pads * 0.5 + arp + drums * 0.08, 0.22) - (lead * 0.6 + pads * 0.5 + arp + drums * 0.08)
    mix = drums + bass + lead + arp + pads + wet
    return filt(mix, "high", 28)[: ns(plan.dur)]


def tape_stop(src, dur):
    n = ns(dur)
    t = tarr(n)
    pos = dur / 3 * (1 - (1 - t / dur) ** 3) * SR  # rate (1-t/T)^2
    idx = np.arange(len(src))
    out = np.stack([np.interp(pos, idx, src[:, c]) for c in range(2)], axis=1)
    out *= np.linspace(1, 0, n)[:, None] ** 0.7
    return filt(out, "low", 3000)


def bitcrush(x, bits=6, hold=4):
    x = x.copy()
    x = np.repeat(x[::hold], hold, axis=0)[:len(x)]
    q = 2 ** (bits - 1)
    return np.round(x * q) / q


def render(plan):
    N = ns(plan.dur)
    fx = np.zeros((N + SR * 4, 2))

    # ----- pass A: hook through kill (with a short ghost continuation) -----
    A = render_groove(plan, plan.t0, plan.kill + 0.6, ghost_after=plan.kill)
    music = np.zeros((N, 2))
    ik = ns(plan.kill)
    music[:ik] = A[:ik]

    # Hook hit at the very first frame.
    place(fx, plan.t0, crash(), 0.9)
    place(fx, plan.t0, supersaw(CH["Am"][2][:4], decay=0.6), 0.35)
    place(fx, plan.t0, sub_boom(1.2), 0.25)
    plan.log(plan.t0, "Hook: kick + bass + pluck motif all start on frame 1, crash + Am stab + sub hit")
    for t, s in plan.bounds:
        names = {"build": "Build: claps, 16th hats, fuller pad",
                 "boundary": "Boundary: open hats, bass filter opens",
                 "charging": "Charging: octave arp enters, filter climbs toward the kill"}
        if s in names:
            plan.log(t, names[s] + " (layers enter on the next 16th)")

    # Charge ticks (before kill).
    tick_notes = [81, 84, 88, 93, 96]
    for i, t in enumerate(plan.pre_charges):
        place(fx, t, blip(tick_notes[i]), GAIN["tick"])
        place(fx, t, blip(tick_notes[i] + 12, dur=0.05), GAIN["tick"] * 0.3, pan=0.3)
        plan.log(t, f"Charge tick #{i + 1} (bleep)")

    # ----- kill: glitch stutter + tape-stop, then sub-boom -----
    sl = ns(0.045)
    stut = A[ik - sl:ik]
    pos = ik
    for g in (0.9, 0.7, 0.5):
        music_seg = bitcrush(stut) * g
        music[pos:pos + sl] += music_seg[: max(0, min(sl, N - pos))]
        pos += sl
    ts = tape_stop(A[ik:], 0.32)
    music[pos:pos + len(ts)] += ts[: max(0, min(len(ts), N - pos))]
    boom = sub_boom(2.4)
    place(fx, plan.kill, boom, 0.85)
    place(fx, plan.kill, crash(dur=1.8, decay=0.45), 0.6)
    plan.log(plan.kill, "KILL: groove hard-cuts; 3x bitcrushed stutter + 0.32 s tape-stop; sub-boom + noise crack")

    # Dead: low drone and a faint heartbeat on the beat.
    dstart = plan.kill + 0.55
    dlen = plan.drop - dstart
    if dlen > 0.2:
        d = drone(dlen + 0.5)
        n = len(d)
        env = np.minimum(1, tarr(n) / 0.8)
        fall = np.clip((plan.drop - (dstart + tarr(n))) / 0.4, 0, 1)
        place(fx, dstart, d * env * fall, 0.09)
        plan.log(dstart, "Dead: near-silence, low A drone fades in")
        k = math.ceil((plan.kill + 1.2) / plan.beat)
        hb = 0
        while k * plan.beat < plan.restart - 0.05:
            place(fx, k * plan.beat, filt(kick(f0=80, f1=38, decay=0.18), "low", 150), 0.25)
            k += 1
            hb += 1
        if hb:
            plan.log(plan.kill + 1.2, f"Faint sub heartbeat on the beat ({hb} beats) while the process is dead")

    # ----- restart: boot sweep, reboot pulse, riser, replay blips -----
    n = ns(0.5)
    t = tarr(n)
    sweep = np.sin(2 * np.pi * np.cumsum(90 * 2 ** (3.2 * t / 0.5)) / SR) * np.sin(np.pi * t / 0.5) ** 2
    place(fx, plan.restart, sweep, 0.14)
    plan.log(plan.restart, "Restart: power-up sweep")
    if plan.riser_start - plan.restart > plan.beat:
        k = math.ceil(plan.restart / plan.beat)
        while k * plan.beat < plan.riser_start - 0.01:
            place(fx, k * plan.beat, filt(kick(), "low", 250), 0.45)
            k += 1
        plan.log(plan.restart, "Reboot: muffled four-on-the-floor kick until the riser")
    rlen = plan.drop - plan.riser_start
    if rlen > 0.3:
        r = riser(rlen)
        r[-ns(min(plan.step, rlen / 4)):] = 0  # tiny gap before the drop
        place(fx, plan.riser_start, r, 0.6, pan=0)
        # Snare roll: 8ths, then 16ths for the last bar, 32nds for the last beat.
        t = plan.riser_start
        rolls = 0
        while t < plan.drop - plan.step * 0.6:
            left = plan.drop - t
            unit = plan.step / 2 if left <= plan.beat else (plan.step if left <= plan.bar else plan.step * 2)
            x = 1 - left / rlen
            place(fx, t, snare(), 0.06 + 0.32 * x ** 2, pan=0.1)
            t += unit
            rolls += 1
        plan.log(plan.riser_start, f"Riser: filtered noise + rising saw + accelerating snare roll ({rlen:.2f} s)")
    for i, t in enumerate(plan.replays):
        place(fx, t, blip(tick_notes[i] - 12, dur=0.07, chirp=-1.0, square=False), GAIN["blip"], pan=-0.2)
        place(fx, t + 0.07, blip(tick_notes[i] - 12, dur=0.05, chirp=-1.0, square=False), GAIN["blip"] * 0.5, pan=0.2)
        plan.log(t, f"Replay blip #{i + 1} (soft, down-chirped: from the journal)")

    # ----- pass B: drop to end -----
    B = render_groove(plan, plan.drop, plan.final)
    music += B[:N]
    place(fx, plan.drop, crash(), 1.0)
    place(fx, plan.drop, supersaw(CH["Am"][2][:4], decay=0.5), 0.35)
    place(fx, plan.drop, sub_boom(1.0), 0.2)
    plan.log(plan.drop, "DROP: full groove back on the bar line, crash + Am stab")
    for i, t in enumerate(plan.live):
        j = i + 2
        place(fx, t, blip(tick_notes[j]), GAIN["tick"])
        place(fx, t, blip(tick_notes[j] + 12, dur=0.05), GAIN["tick"] * 0.3, pan=0.3)
        plan.log(t, f"Live charge tick #{j + 1} (bleep, rising pitch)")

    if plan.summary is not None and plan.wc_l is not None and plan.wc_l > plan.summary:
        plan.log(plan.summary, "Breakdown: kick out, filtered bass/pads hold the E (dominant), cymbal swell")
        place(fx, plan.summary, swell(plan.wc_l - plan.summary), 0.9)
    if plan.wc_l is not None:
        place(fx, plan.wc_l, kick(), 0.9)
        place(fx, plan.wc_l, crash(dur=2.6, decay=0.9), 1.0)
        place(fx, plan.wc_l, supersaw([57, 64, 69, 71, 72, 76], decay=0.9), 0.55)
        place(fx, plan.wc_l, bell(81), 0.35, pan=-0.2)
        place(fx, plan.wc_l, bell(88), 0.25, pan=0.2)
        place(fx, plan.wc_l, sub_boom(1.5), 0.3)
        plan.log(plan.wc_l, "RESOLVE hit on wc_l: E -> Am(add9) supersaw stab, bells, crash, sub")

    # ----- final chord ring-out -----
    ring = plan.dur - plan.final
    fin = [45, 52, 57, 64, 71, 72, 76]
    place(fx, plan.final, supersaw(fin, decay=1.5, dur=ring + 0.1), 0.8)
    place(fx, plan.final, pad([57, 64, 69, 71, 72], ring, cutoff=2200, attack=0.05, release=0.3), 0.35)
    place(fx, plan.final, crash(dur=ring, decay=1.2), 0.8)
    place(fx, plan.final, kick(), 0.9)
    place(fx, plan.final, sub_boom(min(ring, 3.0), f_end=55.0, decay=0.9), 0.3)
    for i, (s, ti) in enumerate(sorted(MOTIF[0].items())):
        tt = plan.final + plan.beat * 2 + s * plan.step
        if tt < plan.dur - 0.6:
            place(fx, tt, bell(CH["Am"][2][ti] + 12, decay=0.8), 0.12 * (1 - i / 10), pan=(-0.4, 0.4)[i % 2])
    plan.log(plan.final, f"End card: final Am(add9) chord + motif echo in bells, rings {ring:.2f} s")
    plan.log(plan.dur - 0.5, "Last 0.5 s: fade to silence at video end")

    fx = reverb(fx[:N], 0.25)
    out = music + fx
    out = filt(out, "high", 25)
    n = ns(0.5)
    out[-n:] *= np.cos(np.linspace(0, np.pi / 2, n))[:, None] ** 2
    if plan.t0 > 0:
        out[: ns(plan.t0)] = 0
    return out


def _bounds_time(self, name):
    for t, s in self.bounds:
        if s == name:
            return t
    return 0.0


Plan.bounds_time = _bounds_time


# ---------------------------------------------------------------- mastering

_K = (([1.53512485958697, -2.69169618940638, 1.19839281085285], [1.0, -1.69065929318241, 0.73248077421585]),
      ([1.0, -2.0, 1.0], [1.0, -1.99004745483398, 0.99007225036621]))


def lufs(x):
    y = x
    for b, a in _K:
        y = signal.lfilter(b, a, y, axis=0)
    blk, hop = ns(0.4), ns(0.1)
    ms = np.array([np.sum(np.mean(y[i:i + blk] ** 2, axis=0)) for i in range(0, len(y) - blk + 1, hop)])
    ld = -0.691 + 10 * np.log10(ms + 1e-20)
    g = ms[ld > -70]
    rel = -0.691 + 10 * np.log10(np.mean(g)) - 10
    g = ms[(ld > -70) & (ld > rel)]
    return -0.691 + 10 * np.log10(np.mean(g))


def true_peak_db(x):
    up = signal.resample_poly(x, 4, 1, axis=0)
    return 20 * np.log10(np.max(np.abs(up)) + 1e-12)


def limit(x, ceiling_db):
    c = 10 ** (ceiling_db / 20)
    up = np.abs(signal.resample_poly(x, 4, 1, axis=0))
    pk = up[: len(x) * 4].reshape(len(x), 4, 2).max(axis=(1, 2))
    need = np.minimum(1.0, c / np.maximum(pk, 1e-9))
    L = ns(0.0025)
    g = uniform_filter1d(minimum_filter1d(need, 2 * L + 1), L + 1)
    rel = math.exp(-1 / (0.08 * SR))
    out = np.empty_like(g)
    prev = 1.0
    for i, v in enumerate(g):
        prev = v if v < prev else 1 - (1 - prev) * rel
        if prev > v:
            prev = v
        out[i] = prev
    return x * out[:, None]


def master(x, target_lufs, tp):
    ceiling = tp - 0.4
    gain = target_lufs - lufs(x)
    for _ in range(6):
        y = limit(x * 10 ** (gain / 20), ceiling)
        L = lufs(y)
        if abs(L - target_lufs) < 0.05:
            break
        gain += target_lufs - L
    p = true_peak_db(y)
    if p > tp - 0.1:
        y *= 10 ** ((tp - 0.1 - p) / 20)
    return y


# ---------------------------------------------------------------------- main

def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("cues")
    ap.add_argument("-o", "--out", required=True)
    ap.add_argument("--bpm", type=float)
    ap.add_argument("--lufs", type=float, default=-14.0)
    ap.add_argument("--tp", type=float, default=-1.5, help="true-peak ceiling for the WAV, dBTP (AAC adds ~0.7 dB)")
    a = ap.parse_args()

    with open(a.cues, encoding="utf-8") as f:
        plan = Plan(json.load(f), a.bpm)
    print(f"bpm {plan.bpm:g}, bar {plan.bar:.3f} s, duration {plan.dur:.3f} s")
    print("sections: " + ", ".join(f"{s}@{t:.2f}" for t, s in plan.bounds))

    x = render(plan)
    y = master(x, a.lufs, a.tp)
    print(f"integrated {lufs(y):.2f} LUFS, true peak {true_peak_db(y):.2f} dBTP (internal meter)")

    d = RNG.random(y.shape) - RNG.random(y.shape)
    pcm = np.clip(np.round(y * 32767 + d), -32768, 32767).astype(np.int16)
    wavfile.write(a.out, SR, pcm)
    print(f"wrote {a.out} ({len(pcm) / SR:.3f} s, stereo, {SR} Hz)")
    print("\ntimeline:")
    for t, w in sorted(plan.events):
        print(f"  {t:6.2f}s  {w}")


if __name__ == "__main__":
    main()
