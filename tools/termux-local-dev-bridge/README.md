# Termux Local Dev Bridge (Node.js)

A small, project-scoped MCP server for Termux using Node.js and the official MCP JavaScript SDK.

## Install

```bash
pkg install nodejs git
cd tools/termux-local-dev-bridge
chmod +x install-termux.sh
./install-termux.sh
```

## Run

Point it at one trusted project directory (not your whole Termux home or shared storage):

```bash
export DEV_BRIDGE_ROOT="$HOME/my-project"
./run-server.sh
```

The server uses MCP stdio transport. A compatible local MCP host or tunnel client must launch it. This package does not itself create a public endpoint or connect ChatGPT.

## Tools

- `project_info`: configured root and top-level entries
- `list_files`: browse project files
- `read_file`: read UTF-8 text files (256 KiB limit)
- `write_file`: create/replace UTF-8 text files (256 KiB limit)
- `run_command`: limited Git, Node syntax-check, and selected npm scripts
- `git_status`, `git_diff`

## Safety notes

- Paths are confined to the configured project root; symlinks are rejected for reads/listing.
- Common secret files and folders (such as .env, key files, .ssh, and credentials) are blocked.
- Commands are spawned without a shell and have a small allowlist.
- npm scripts are project-defined code and run with Termux app permissions. Only use trusted projects.
- This is not an OS sandbox: processes have the permissions of the Termux app.
- Do not expose this server directly to the public internet.
- Keep tunnel credentials out of this repository.
