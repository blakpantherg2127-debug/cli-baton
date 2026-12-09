// Pluggable notifications. Channels: log (always safe), toast (Windows desktop), webhook
// (phone push via ntfy or similar; off by default). Only these events notify:
// routes-exhausted, auth, consecutive-failures, finished.
import { appendFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { dataPath } from "./paths.js";
import { getEnv, redact } from "./env.js";

export const EVENTS = ["routes-exhausted", "auth", "consecutive-failures", "finished"];

export const channels = {
  log: async ({ event, title, message }) => {
    appendFileSync(dataPath("logs", "notifications.log"), `[${new Date().toISOString()}] ${event} | ${title} | ${message.replace(/\n/g, " / ")}\n`);
  },
  // Windows toast through PowerShell + WinRT, no modules needed. Text goes through env
  // vars, never interpolated into the script.
  toast: async ({ title, message }) => {
    if (process.platform !== "win32") return;
    const script = [
      "[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] > $null",
      "$t = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)",
      "$x = $t.GetElementsByTagName('text')",
      "$x.Item(0).AppendChild($t.CreateTextNode($env:GW_TOAST_TITLE)) > $null",
      "$x.Item(1).AppendChild($t.CreateTextNode($env:GW_TOAST_BODY)) > $null",
      "$n = [Windows.UI.Notifications.ToastNotification]::new($t)",
      "[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe').Show($n)"
    ].join("; ");
    await new Promise((resolve) => {
      const p = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
        windowsHide: true, stdio: "ignore",
        env: { ...process.env, GW_TOAST_TITLE: title.slice(0, 120), GW_TOAST_BODY: message.slice(0, 400) }
      });
      p.on("error", resolve);
      p.on("close", resolve);
    });
  },
  // Phone push stub: set NOTIFY_WEBHOOK_URL in .env (for example an ntfy topic URL,
  // https://ntfy.sh/<your-private-topic>) and add "webhook" to notify.channels.
  // Pushover: point NOTIFY_WEBHOOK_URL at a small relay, or add a channel here.
  webhook: async ({ event, title, message }) => {
    const url = getEnv("NOTIFY_WEBHOOK_URL");
    if (!url) return;
    await fetch(url, { method: "POST", headers: { title, tags: event, "content-type": "text/plain" }, body: message }).catch(() => {});
  }
};

export class Notifier {
  constructor({ channelNames = ["log"], extra = {} } = {}) {
    const fromEnv = getEnv("GATEWAY_NOTIFY_CHANNELS");
    this.names = fromEnv ? fromEnv.split(",").map((s) => s.trim()).filter(Boolean) : channelNames;
    this.channels = { ...channels, ...extra };
  }

  async notify(event, title, message) {
    if (!EVENTS.includes(event)) throw new Error(`not a notifiable event: ${event}`);
    const payload = { event, title: redact(title), message: redact(message) };
    for (const name of this.names) {
      const ch = this.channels[name];
      if (!ch) continue;
      try { await ch(payload); } catch { /* a broken channel must not stop the job */ }
    }
  }
}
