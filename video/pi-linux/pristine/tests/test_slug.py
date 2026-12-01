import sys; sys.path.insert(0, "src")
from slug import slugify
assert slugify("Hello World") == "hello-world"
assert slugify("  Durable Linux, on Windows!  ") == "durable-linux-on-windows", slugify("  Durable Linux, on Windows!  ")
