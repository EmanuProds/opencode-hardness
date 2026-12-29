#!/usr/bin/env bash
#
# install.sh — Installs all OpenCode plugins from this repository.
#
# OpenCode loads plugins from ~/.config/opencode/plugins/ as either:
#   - *.ts/*.js files (file plugins, no dependency management)
#   - Directories with package.json (package plugins, deps auto-installed)
#
# This installer uses the PACKAGE PLUGIN pattern: each plugin is a directory
# with its own package.json declaring @opencode/plugin as a dependency.
# OpenCode auto-installs deps into ~/.config/opencode/node_modules/ (global)
# or the plugin's own node_modules/ (if configured).
#
# Structure convention in this repo:
#   plugins/<name>/main.ts              — real plugin (Plugin.define)
#   plugins/<name>/modules/*.ts         — sibling modules
#   plugins/<name>/package.json         — plugin manifest (name, exports, deps)
#
# Installed layout:
#   ~/.config/opencode/plugins/<name>/package.json      — plugin manifest
#   ~/.config/opencode/plugins/<name>/main.ts           — real plugin
#   ~/.config/opencode/plugins/<name>/modules/*.ts      — modules
#   ~/.config/opencode/plugins/<name>/lib/*.ts          — lib (if exists)
#
# No root entrypoint *.ts files are created. OpenCode discovers the plugin
# by its directory name and loads the "main" export from package.json.

set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PLUGINS_SRC_DIR="${REPO_DIR}/plugins"

# Plugins mantidos no repo mas fora do install padrão (protocolo de receipt
# opcional — ative copiando manualmente para ~/.config/opencode/plugins/).
OPTIONAL_PLUGINS=("delegation")
PLUGIN_DST_DIR="${HOME}/.config/opencode/plugins"
CONFIG_SRC="${REPO_DIR}/opencode.json"
CONFIG_DST="${HOME}/.config/opencode/opencode.json"
AGENTS_SRC="${REPO_DIR}/AGENTS.md"
AGENTS_DST="${HOME}/.config/opencode/AGENTS.md"
COMMANDS_SRC="${REPO_DIR}/commands"
COMMANDS_DST="${HOME}/.config/opencode/commands"
AGENTS_DEF_SRC="${REPO_DIR}/agents"
AGENTS_DEF_DST="${HOME}/.config/opencode/agents"

echo "==> Installing OpenCode plugins from opencode-hardness"

# --- Ensure plugin directory exists ---
mkdir -p "${PLUGIN_DST_DIR}"

# --- Ensure commands directory exists ---
mkdir -p "${COMMANDS_DST}"

# --- Ensure agents directory exists ---
mkdir -p "${AGENTS_DEF_DST}"

# --- Remove stale/obsolete plugin files from previous installs ---
# Old file-plugin entrypoints (*.ts at root of plugins/)
rm -f "${PLUGIN_DST_DIR}"/*.ts "${PLUGIN_DST_DIR}"/*.js
# Old top-level dirs that are not plugins
rm -rf "${PLUGIN_DST_DIR}/lib" "${PLUGIN_DST_DIR}/modules"
# Obsolete since the orchestration removal: delegation is optional now
rm -rf "${PLUGIN_DST_DIR}/delegation"

# --- Remove obsolete agents/commands from previous installs ---
rm -f "${AGENTS_DEF_DST}/orchestrate.md"
rm -f "${COMMANDS_DST}/delegation-receipt.md" \
      "${COMMANDS_DST}/gate-metrics.md" \
      "${COMMANDS_DST}/gate-metrics-clear.md" \
      "${COMMANDS_DST}/gate-metrics-list.md"

installed=0

# --- Install each plugin directory ---
for plugin_dir in "${PLUGINS_SRC_DIR}"/*/; do
  plugin_name="$(basename "${plugin_dir}")"

  # Skip optional plugins (kept in repo, not installed by default).
  for optional in "${OPTIONAL_PLUGINS[@]}"; do
    if [[ "${plugin_name}" == "${optional}" ]]; then
      echo "   skipping optional plugin: ${plugin_name} (install manually if needed)"
      continue 2
    fi
  done

  # Skip non-plugin directories (e.g. lib/).
  # A plugin must have main.ts (or main.js) inside.
  entrypoint_main_ts="${plugin_dir}/main.ts"
  entrypoint_main_js="${plugin_dir}/main.js"
  if [[ ! -f "${entrypoint_main_ts}" && ! -f "${entrypoint_main_js}" ]]; then
    echo "   skipping non-plugin directory: ${plugin_name}"
    continue
  fi

  # Destination plugin directory
  plugin_dst_sub="${PLUGIN_DST_DIR}/${plugin_name}"
  rm -rf "${plugin_dst_sub}"
  mkdir -p "${plugin_dst_sub}"

  # Copy the real plugin (main.ts takes precedence over main.js)
  if [[ -f "${entrypoint_main_ts}" ]]; then
    cp "${entrypoint_main_ts}" "${plugin_dst_sub}/main.ts"
  elif [[ -f "${entrypoint_main_js}" ]]; then
    cp "${entrypoint_main_js}" "${plugin_dst_sub}/main.js"
  fi

  # Copy sibling module files (flat), so relative imports resolve inside the subfolder.
  for module_file in "${plugin_dir}"*.ts "${plugin_dir}"*.js; do
    [[ -e "${module_file}" ]] || continue
    module_base="$(basename "${module_file}")"
    if [[ "${module_base}" == "main.ts" || "${module_base}" == "main.js" ]]; then
      continue
    fi
    if [[ "${module_base}" == *.test.ts || "${module_base}" == *.test.js ]]; then
      continue
    fi
    if [[ "${module_base}" == *helper* || "${module_base}" == *mock* ]]; then
      continue
    fi
    # Never install manifests or docs in the plugin copy.
    if [[ "${module_base}" == "package.json" || "${module_base}" == README* ]]; then
      continue
    fi
    cp "${module_file}" "${plugin_dst_sub}/${module_base}"
  done

  # Copy subdirectories (e.g. modules/, lib/) preserving structure.
  for sub_dir in "${plugin_dir}"*/; do
    [[ -d "${sub_dir}" ]] || continue
    sub_name="$(basename "${sub_dir}")"
    # Skip system directories that are not plugin modules.
    if [[ "${sub_name}" == "node_modules" || "${sub_name}" == "agents" ]]; then
      continue
    fi
    target_sub="${plugin_dst_sub}/${sub_name}"
    mkdir -p "${target_sub}"
    (cd "${sub_dir}" && find . -type f \
      ! -name '*.test.ts' ! -name '*.test.js' \
      ! -name '*helper*' ! -name '*mock*' \
      ! -name 'package.json' ! -name 'README*' \
      -print0) | while IFS= read -r -d '' f; do
      rel="${f#./}"
      mkdir -p "${target_sub}/$(dirname "${rel}")"
      cp "${sub_dir}${rel}" "${target_sub}/${rel}"
    done
  done

  # Create package.json for the plugin (package plugin pattern).
  # This lets OpenCode manage dependencies (@opencode/plugin) automatically.
  cat > "${plugin_dst_sub}/package.json" <<JSON
{
  "name": "@opencode-hardness/${plugin_name}",
  "version": "0.0.0",
  "type": "module",
  "exports": {
    ".": "./main.ts"
  },
  "dependencies": {
    "@opencode/plugin": "^2.0.0"
  }
}
JSON

  echo "   plugin installed: ${plugin_name}"
  installed=$((installed + 1))
done

if [[ "${installed}" -eq 0 ]]; then
  echo "   ERROR: no plugins were installed." >&2
  exit 1
fi

echo "   ${installed} plugin(s) installed to ${PLUGIN_DST_DIR}"

# --- Install plugin dependencies (auto-detect bun or npm) ---
# Each plugin directory has its own package.json declaring @opencode/plugin.
# We run install in the global plugins dir so all plugins share one node_modules.
if command -v bun >/dev/null 2>&1; then
  echo "   Installing plugin dependencies with bun..."
  (cd "${PLUGIN_DST_DIR}" && bun install --no-save 2>/dev/null || true)
elif command -v npm >/dev/null 2>&1; then
  echo "   Installing plugin dependencies with npm..."
  (cd "${PLUGIN_DST_DIR}" && npm install --no-save 2>/dev/null || true)
else
  echo "   WARNING: neither bun nor npm found. Plugin dependencies must be installed manually."
fi

# --- Install commands ---
if [[ -d "${COMMANDS_SRC}" ]]; then
  # Clean destination first to remove stale commands from previous installs
  rm -f "${COMMANDS_DST}"/*.md
  cp -r "${COMMANDS_SRC}"/* "${COMMANDS_DST}/"
  cmd_count=$(ls -1 "${COMMANDS_SRC}"/*.md 2>/dev/null | wc -l)
  echo "   ${cmd_count} command(s) installed to ${COMMANDS_DST}"
else
  echo "   WARNING: commands directory not found at ${COMMANDS_SRC}, skipping."
fi

# --- Install agent definitions ---
if [[ -d "${AGENTS_DEF_SRC}" ]]; then
  # Clean destination first to remove stale agents from previous installs
  rm -f "${AGENTS_DEF_DST}"/*.md
  cp -r "${AGENTS_DEF_SRC}"/* "${AGENTS_DEF_DST}/"
  agent_count=$(ls -1 "${AGENTS_DEF_SRC}"/*.md 2>/dev/null | wc -l)
  echo "   ${agent_count} agent definition(s) installed to ${AGENTS_DEF_DST}"
else
  echo "   WARNING: agents directory not found at ${AGENTS_DEF_SRC}, skipping."
fi

# --- Backup and install opencode.json ---
if [[ -f "${CONFIG_SRC}" ]]; then
  if [[ -f "${CONFIG_DST}" ]]; then
    BACKUP="${CONFIG_DST}.bak.$(date +%Y%m%d%H%M%S)"
    cp "${CONFIG_DST}" "${BACKUP}"
    echo "   backup of existing config: ${BACKUP}"
  fi
  cp "${CONFIG_SRC}" "${CONFIG_DST}"
  echo "   opencode.json installed to ${CONFIG_DST}"
else
  echo "   WARNING: opencode.json not found at ${CONFIG_SRC}, skipping."
fi

# --- Backup and install AGENTS.md ---
if [[ -f "${AGENTS_SRC}" ]]; then
  if [[ -f "${AGENTS_DST}" ]]; then
    BACKUP="${AGENTS_DST}.bak.$(date +%Y%m%d%H%M%S)"
    cp "${AGENTS_DST}" "${BACKUP}"
    echo "   backup of existing AGENTS.md: ${BACKUP}"
  fi
  cp "${AGENTS_SRC}" "${AGENTS_DST}"
  echo "   AGENTS.md installed to ${AGENTS_DST}"
else
  echo "   WARNING: AGENTS.md not found at ${AGENTS_SRC}, skipping."
fi

echo "==> Installation complete."