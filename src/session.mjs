// Session agent: whose hands a record is written by. The source, in order:
//   · PLAN_AGENT, explicitly (overrides everything);
//   · the Claude Code session name (`/rename`): CLAUDE_CODE_SESSION_ID → session log <CLAUDE_CONFIG_DIR|~/.claude>/projects/*/<id>.jsonl,
//     the last line {"type":"custom-title","customTitle":…}. The log format is internal to Claude Code: not found / not parsed means
//     records without an agent and a warning on write, not a refusal.
// via: PLAN_VIA, otherwise agent inside Claude Code (CLAUDECODE=1), otherwise cli.
import { closeSync, existsSync, fstatSync, openSync, readdirSync, readSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const NAME_RE = /^[A-Za-z0-9_~-]{1,32}$/; // = core.AGENT_NAME_RE (short agent name)
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TAIL = 4 << 20; // log tail: the name is rewritten into the log during the session, the latest one is near the end

// the latest session name from the log tail; no file or no name means null
export function sessionTitle(id, env = process.env) {
    if (!UUID_RE.test(id ?? "")) return null;
    const projects = join(env.CLAUDE_CONFIG_DIR || join(env.HOME || homedir(), ".claude"), "projects");
    let dirs;
    try { dirs = readdirSync(projects); } catch { return null; }
    const file = dirs.map((d) => join(projects, d, `${id}.jsonl`)).find((f) => existsSync(f));
    if (!file) return null;
    let fd;
    try {
        fd = openSync(file, "r");
        const size = fstatSync(fd).size, len = Math.min(size, TAIL), buf = Buffer.alloc(len);
        readSync(fd, buf, 0, len, size - len);
        const lines = buf.toString("utf8").split("\n");
        for (let i = lines.length - 1; i >= 0; i--) {
            if (!lines[i].includes('"custom-title"')) continue;
            try { const r = JSON.parse(lines[i]); if (r.type === "custom-title" && typeof r.customTitle === "string") return r.customTitle; } catch { /* cut first line of the tail */ }
        }
        return null;
    } catch { return null; } finally { if (fd !== undefined) closeSync(fd); }
}

// { agent, via, warn }: warn is why records will go without an agent (printed on write)
export function sessionAgent(env = process.env) {
    const inClaude = env.CLAUDECODE === "1";
    const via = env.PLAN_VIA || (inClaude ? "agent" : "cli");
    if (env.PLAN_AGENT) return { agent: env.PLAN_AGENT, via, warn: null };
    if (!inClaude) return { agent: null, via, warn: null };
    const title = sessionTitle(env.CLAUDE_CODE_SESSION_ID, env);
    if (title === null) return { agent: null, via, warn: "session without a name, records go without an agent: /rename <name> (or PLAN_AGENT)" };
    if (!NAME_RE.test(title)) return { agent: null, via, warn: `session name «${title.slice(0, 40)}» does not fit an agent name ([A-Za-z0-9_~-], up to 32 characters): /rename or PLAN_AGENT` };
    return { agent: title, via, warn: null };
}
