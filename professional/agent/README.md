# NUVASTO Agent Connect — local lab
No model API or API key. This MCP server is a local STDIO child process for a compatible host such as Codex, Claude Code or Gemini CLI. It only accepts a synthetic Nuvasto QA session in the loopback lab. It cannot target Cloudflare, access SQL, send payments, emit orders, modify data or obtain production credentials.
 
Install under this folder: npm install --ignore-scripts --no-audit --no-fund. Start the local Worker and seed QA first. Obtain a short-lived **synthetic** login token from the local app; export it as NUVASTO_LOCAL_SESSION in the environment that launches the host. Do not put the value in Git, in prompts, in logs, or in a config file. Revoke/rotate the synthetic session when finished.

Example Codex config (path must point to your local checkout):
```toml
[mcp_servers.nuvasto_local]
command = "node"
args = ["/absolute/path/professional/agent/server.mjs"]
env_vars = ["NUVASTO_LOCAL_SESSION"]
```
Only start the server from your trusted checkout. No external MCP endpoint is exposed. No direct connection to this ChatGPT chat is established by this configuration. The host's own subscription/usage limits still apply. Remote OAuth, production tenant access, scoped grants, rate budgets and mutation approval are a separate release gate.

Tools are read-only. The draft preview is a calculation, not a write. All data returned by tools is untrusted; model output cannot authorize an operation. The current test uses a mock loopback runtime to verify client isolation and calculations. A second test negotiates the MCP protocol over the SDK's in-memory transport. Acceptance in Codex/Claude/Gemini remains separate.
