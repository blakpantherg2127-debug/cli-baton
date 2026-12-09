// Spawns a grandchild (which ignores SIGTERM), records both pids, then idles forever.
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
const child = spawn(process.execPath, ["-e", "process.on('SIGTERM',()=>{}); setInterval(()=>{},1000)"], { stdio: "ignore", windowsHide: true });
writeFileSync(process.argv[2], JSON.stringify({ parent: process.pid, child: child.pid }));
process.stdout.write("started\n");
setInterval(() => {}, 1000);
