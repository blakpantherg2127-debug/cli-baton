// Prints a lot of output, or echoes stdin, depending on argv[2].
if (process.argv[2] === "flood") { const line = "x".repeat(1023) + "\n"; for (;;) { if (!process.stdout.write(line)) await new Promise((r) => process.stdout.once("drain", r)); } }
let input = ""; process.stdin.on("data", (c) => (input += c)); process.stdin.on("end", () => { process.stdout.write(`echo:${input}`); process.stderr.write("warn"); process.exit(Number(process.argv[3] ?? 0)); });
