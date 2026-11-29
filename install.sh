#!/usr/bin/env bash
#
# install.sh — Installs all OpenCode plugins from this repository.
#
# The OpenCode host loads every *.ts / *.js file directly under
# ${HOME}/.config/opencode/plugins/ as a plugin entrypoint.
#
# Structure convention in this repo:
#   plugins/<name>/<name>.ts          — plugin entrypoint (Plugin.define)
#   plugins/<name>/main.ts                  — real plugin entrypoint (Plugin.define)
#   plugins/<name>/modules/*.ts       — sibling modules (delegation)
#
# Installed layout:
#   ~/.config/opencode/plugins/<name>.ts                — entrypoint (re-export)
#   ~/.config/opencode/plugins/<name>/main.ts           — real plugin (delegation)
#   ~/.config/opencode/plugins/<name>/modules/*.ts      — modules (delegation)
#
# For plugins that are a single file (no sibling subfolder), the entrypoint is
# copied directly to ~/.config/opencode/plugins/<name>.ts.
#
# Backs up existing configuration before overwriting.
#
# Usage:
#   ./install.sh
#

set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PLUGINS_SRC_DIR="${REPO_DIR}/plugins"
PLUGIN_DST_DIR="${HOME}/.config/opencode/plugins"
CONFIG_SRC="${REPO_DIR}/opencode.json"
CONFIG_DST="${HOME}/.config/opencode/opencode.json"

echo "==> Installing OpenCode plugins from opencode-hardness"

# --- Ensure plugin directory exists ---
mkdir -p "${PLUGIN_DST_DIR}"

# --- Remove stale/obsolete plugin files from previous installs ---
rm -f "${PLUGIN_DST_DIR}/server.js" "${PLUGIN_DST_DIR}/modtest.ts"
rm -rf "${PLUGIN_DST_DIR}/lib" "${PLUGIN_DST_DIR}/modules"

installed=0

# --- Install each plugin directory ---
for plugin_dir in "${PLUGINS_SRC_DIR}"/*/; do
  plugin_name="$(basename "${plugin_dir}")"

  # Skip non-plugin directories (e.g. lib/).
  # Accept <name>.ts/<name>.js OR main.ts/main.js inside the plugin folder.
  entrypoint_ts="${plugin_dir}/${plugin_name}.ts"
  entrypoint_js="${plugin_dir}/${plugin_name}.js"
  entrypoint_main_ts="${plugin_dir}/main.ts"
  entrypoint_main_js="${plugin_dir}/main.js"
  if [[ ! -f "${entrypoint_ts}" && ! -f "${entrypoint_js}" && \
        ! -f "${entrypoint_main_ts}" && ! -f "${entrypoint_main_js}" ]]; then
    echo "   skipping non-plugin directory: ${plugin_name}"
    continue
  fi

  # Determine where the real plugin code lives.
  # Convention: plugins/<name>/main.ts (real plugin inside subfolder)
  # Fallback:   plugins/<name>/<name>.ts (single-file plugin)
  if [[ -f "${entrypoint_main_ts}" || -f "${entrypoint_main_js}" ]]; then
    real_entrypoint="${entrypoint_main_ts:-${entrypoint_main_js}}"
  else
    real_entrypoint="${plugin_dir}/${plugin_name}.ts"
    real_js="${plugin_dir}/${plugin_name}.js"
  fi

  # Create the plugin subfolder and copy the real plugin + modules into it.
  # Clean first so stale files from previous installs (e.g. renamed modules)
  # do not linger inside the plugin directory.
  plugin_dst_sub="${PLUGIN_DST_DIR}/${plugin_name}"
  rm -rf "${plugin_dst_sub}"
  mkdir -p "${plugin_dst_sub}"

  # Copy the real plugin into the subfolder (main.ts takes precedence over <name>.ts).
  if [[ -f "${entrypoint_main_ts}" ]]; then
    cp "${entrypoint_main_ts}" "${plugin_dst_sub}/main.ts"
  elif [[ -f "${entrypoint_main_js}" ]]; then
    cp "${entrypoint_main_js}" "${plugin_dst_sub}/main.js"
  fi
  if [[ -f "${entrypoint_ts}" ]]; then
    cp "${entrypoint_ts}" "${plugin_dst_sub}/${plugin_name}.ts"
  fi
  if [[ -f "${entrypoint_js}" ]]; then
    cp "${entrypoint_js}" "${plugin_dst_sub}/${plugin_name}.js"
  fi

  # Copy sibling module files (flat), so relative imports resolve inside the subfolder.
  for module_file in "${plugin_dir}"*.ts "${plugin_dir}"*.js; do
    [[ -e "${module_file}" ]] || continue
    module_base="$(basename "${module_file}")"
    if [[ "${module_base}" == "${plugin_name}.ts" || "${module_base}" == "${plugin_name}.js" || \
          "${module_base}" == "main.ts" || "${module_base}" == "main.js" ]]; then
      continue
    fi
    if [[ "${module_base}" == *.test.ts || "${module_base}" == *.test.js ]]; then
      continue
    fi
    if [[ "${module_base}" == *helper* || "${module_base}" == *mock* ]]; then
      continue
    fi
    cp "${module_file}" "${plugin_dst_sub}/${module_base}"
  done

  # Copy subdirectories (e.g. modules/) preserving structure.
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
      -print0) | while IFS= read -r -d '' f; do
      rel="${f#./}"
      mkdir -p "${target_sub}/$(dirname "${rel}")"
      cp "${sub_dir}${rel}" "${target_sub}/${rel}"
    done
  done

  # Create the root entrypoint that re-exports the real plugin from the subfolder.
  # This lets the OpenCode host discover the plugin as a single *.ts file while
  # keeping the actual code neatly inside plugins/<name>/.
  cat > "${PLUGIN_DST_DIR}/${plugin_name}.ts" <<TS
// Auto-generated by install.sh — re-exports the real plugin from ${plugin_name}/.
import { Plugin } from "@opencode/plugin";
import delegation from "./${plugin_name}/main.ts";
export default delegation;
TS

  echo "   plugin installed: ${plugin_name}"
  installed=$((installed + 1))
done

if [[ "${installed}" -eq 0 ]]; then
  echo "   ERROR: no plugins were installed." >&2
  exit 1
fi

echo "   ${installed} plugin(s) installed to ${PLUGIN_DST_DIR}"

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

echo "==> Installation complete."