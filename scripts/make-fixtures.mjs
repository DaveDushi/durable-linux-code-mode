// Writes data/orders.csv (1,000 orders) and data/customers.json. Seeded, so the files are
// the same every time. Exactly 5 customers end up with more than $100 unpaid; one more sits
// at exactly $100.00 to catch an off-by-one rule.
import { mkdirSync, writeFileSync } from "node:fs";

let seed = 20261130;
const rand = () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const pick = (xs) => xs[Math.floor(rand() * xs.length)];

const first = ["Ada", "Ben", "Cleo", "Dev", "Eli", "Fay", "Gus", "Hana", "Ivo", "Jun", "Kai", "Lena", "Milo", "Nia", "Otto", "Pia", "Quin", "Rosa", "Sam", "Tara"];
const last = ["Okafor", "Lindqvist", "Moreau", "Tanaka", "Silva", "Novak", "Haddad", "Kowalski", "Byrne", "Reyes", "Ivanova", "Mensah"];

const customers = [];
for (let i = 1; i <= 60; i++) {
  const name = `${pick(first)} ${pick(last)}`;
  customers.push({
    customer_id: `C${String(i).padStart(3, "0")}`,
    name,
    email: `${name.toLowerCase().replace(" ", ".")}@example.com`,
  });
}

// Unpaid order amounts in cents: five customers over $100, then C028 at exactly $100.00.
const owed = {
  C007: [6250, 4999, 3001],
  C019: [18999, 12021],
  C033: [10050],
  C041: [4000, 4000, 4000, 4000],
  C052: [25000, 9990, 14000],
  C028: [5000, 5000],
};

const orders = [];
for (const [customer_id, amounts] of Object.entries(owed)) {
  for (const cents of amounts) orders.push({ customer_id, cents, paid: false });
}
// A few small unpaid orders elsewhere, each customer's total kept under $95.
const small = {};
while (orders.length < 40) {
  const c = pick(customers).customer_id;
  if (c in owed) continue;
  const cents = 500 + Math.floor(rand() * 2500);
  if ((small[c] ?? 0) + cents >= 9500) continue;
  small[c] = (small[c] ?? 0) + cents;
  orders.push({ customer_id: c, cents, paid: false });
}
while (orders.length < 1000) {
  orders.push({ customer_id: pick(customers).customer_id, cents: 500 + Math.floor(rand() * 30000), paid: true });
}

for (let i = orders.length - 1; i > 0; i--) {
  const j = Math.floor(rand() * (i + 1));
  [orders[i], orders[j]] = [orders[j], orders[i]];
}
const rows = orders.map(
  (o, i) => `O${String(i + 1).padStart(5, "0")},${o.customer_id},${(o.cents / 100).toFixed(2)},${o.paid}`,
);
mkdirSync("data", { recursive: true });
writeFileSync("data/orders.csv", ["order_id,customer_id,amount,paid", ...rows].join("\n") + "\n");
writeFileSync("data/customers.json", JSON.stringify(customers, null, 2) + "\n");

const unpaid = {};
for (const o of orders) if (!o.paid) unpaid[o.customer_id] = (unpaid[o.customer_id] ?? 0) + o.cents;
const over = Object.entries(unpaid).filter(([, c]) => c > 10000);
if (over.length !== 5) throw new Error(`expected 5 customers over $100, got ${over.length}`);
console.log(
  `orders: ${orders.length}, customers: ${customers.length}, over $100 unpaid: ` +
    over.map(([c, v]) => `${c}=$${(v / 100).toFixed(2)}`).join(" "),
);
