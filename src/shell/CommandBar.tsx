import { useState, useRef, useEffect, useCallback } from "react";
import type { InstalledModule } from "@/types/module";
import { isTauri, safeInvoke } from "@/lib/tauri";
import { notify } from "@/sdk/notify";

type RegisteredCommand = {
  module_id: string;
  module_name: string;
  enabled: boolean;
  command_id: string;
  name: string;
  description: string;
  alias: string;
  default_alias: string;
  conflict: boolean;
};

interface Props {
  modules: InstalledModule[];
  onModuleSelect: (module: InstalledModule) => void;
  onCommand: (command: string) => void;
  /** Single character used as command prefix (default ">"). */
  commandPrefix?: string;
}

export default function CommandBar({ modules, onModuleSelect, onCommand, commandPrefix = ">" }: Props) {
  const prefix = (commandPrefix && String(commandPrefix).trim()) || ">";
  const prefixChar = prefix.charAt(0);
  const [query, setQuery] = useState("");
  const [focused, setFocused] = useState(false);
  const [commands, setCommands] = useState<RegisteredCommand[]>([]);
  const [cmdFocused, setCmdFocused] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => { inputRef.current?.focus(); }, []);

  useEffect(() => {
    const focus = () => inputRef.current?.focus();
    window.addEventListener("focus", focus);
    return () => window.removeEventListener("focus", focus);
  }, []);

  const filtered = query.trim()
    ? modules.filter((m) =>
        m.manifest.name.toLowerCase().includes(query.toLowerCase()) ||
        m.manifest.description.toLowerCase().includes(query.toLowerCase())
      )
    : [];

  // Load command registry (for autocomplete + conflict display)
  useEffect(() => {
    if (!isTauri()) return;
    safeInvoke<RegisteredCommand[]>("list_commands")
      .then((res) => setCommands(res ?? []))
      .catch(() => setCommands([]));
  }, [modules.length]);

  const queryTrim = query.trim();
  const isCommandMode = prefixChar && queryTrim.startsWith(prefixChar);
  const cmdText = isCommandMode ? queryTrim.slice(prefixChar.length).trim() : queryTrim;
  const [cmdAlias, ...cmdRest] = cmdText.split(/\s+/).filter(Boolean);
  const cmdArgs = cmdRest.join(" ");

  const cmdMatches = cmdAlias
    ? commands
        .filter((c) => c.alias.toLowerCase().startsWith(cmdAlias.toLowerCase()))
        .sort((a, b) => a.alias.localeCompare(b.alias))
        .slice(0, 8)
    : commands
        .filter((c) => !c.conflict)
        .sort((a, b) => a.alias.localeCompare(b.alias))
        .slice(0, 8);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === "Enter" && isCommandMode) {
        e.preventDefault();
        e.stopPropagation();
        if (!cmdAlias) {
          notify.error("Command missing", `Type a command alias after ${prefixChar}, e.g. ${prefixChar}ss <args>`);
          return;
        }
        onCommand(`${cmdAlias} ${cmdArgs}`.trim());
        setQuery("");
        setFocused(false);
        inputRef.current?.blur();
        return;
      } else if (e.key === "Enter" && !isCommandMode && cmdAlias) {
        // Avoid accidental form submits / blurs.
        e.preventDefault();
        // Allow shorthand without ">" when it matches a registered alias exactly.
        const exact = commands.find((c) => c.alias.toLowerCase() === cmdAlias.toLowerCase());
        if (exact) {
          onCommand(`${cmdAlias} ${cmdArgs}`.trim());
          setQuery("");
          setFocused(false);
          inputRef.current?.blur();
          return;
        }
      }
      if (e.key === "Enter" && filtered.length === 1 && !isCommandMode) {
        e.preventDefault();
        onModuleSelect(filtered[0]);
        setQuery("");
        setFocused(false);
        inputRef.current?.blur();
      } else if (e.key === "Escape") {
        setQuery("");
        inputRef.current?.blur();
      }
    },
    [isCommandMode, cmdAlias, cmdArgs, commands, filtered, onCommand, onModuleSelect]
  );

  const showModuleResults = focused && query.trim().length > 0 && filtered.length > 0 && !isCommandMode;
  const showCommandResults = focused && (isCommandMode || (!!cmdAlias && cmdMatches.length > 0)) && cmdMatches.length > 0;

  return (
    <div className="relative">
      <div className="flex items-center gap-3 px-4 py-3 rounded-xl bg-card border border-line">
        <svg className="w-4 h-4 text-fg-3 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-5.197-5.197m0 0A7.5 7.5 0 105.196 5.196a7.5 7.5 0 0010.607 10.607z" />
        </svg>
        <input
          ref={inputRef}
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onFocus={() => setFocused(true)}
          onBlur={() => setTimeout(() => setFocused(false), 200)}
          onKeyDown={handleKeyDown}
          placeholder={`Search modules or type ${prefixChar} for commands...`}
          className="flex-1 bg-transparent text-[13px] text-fg placeholder:text-fg-3 outline-none"
        />
        <div className="flex items-center gap-1 px-2 py-1 rounded-md bg-bg border border-line text-[10px] text-fg-3 font-mono shrink-0">
          Ctrl+Space
        </div>
      </div>

      {showCommandResults && (
        <div
          className="absolute top-full left-0 right-0 z-50 mt-2 rounded-xl bg-card border border-line shadow-2xl overflow-hidden"
          // Defensive: never let an invisible/closing dropdown intercept clicks.
          style={{ pointerEvents: showCommandResults ? "auto" : "none" }}
        >
          <div className="px-4 py-2 text-[10px] uppercase tracking-widest text-fg-3 border-b border-line/50">
            Commands
          </div>
          {cmdMatches.map((c) => {
            const disabled = !c.enabled;
            const conflict = c.conflict;
            const hint = `${prefixChar}${c.alias} <args>`;
            return (
              <button
                key={`${c.module_id}:${c.command_id}`}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  if (conflict) {
                    notify.error("Alias conflict", `${prefixChar}${c.alias} is defined by multiple modules. Change an alias in module settings.`);
                    return;
                  }
                  if (disabled) {
                    notify.error("Module disabled", `${c.module_name} is disabled.`);
                    return;
                  }
                  setQuery(`${prefixChar}${c.alias} `);
                  inputRef.current?.focus();
                }}
                className="w-full flex items-center gap-3 px-4 py-3 hover:bg-card-hover transition-colors text-left border-b border-line/50 last:border-0"
              >
                <div className="min-w-0 flex-1">
                  <div className="text-[13px] text-fg font-medium truncate">
                    {hint}{" "}
                    {disabled && <span className="text-[11px] text-fg-3">(disabled)</span>}
                    {conflict && <span className="text-[11px] text-fg-3">(conflict)</span>}
                  </div>
                  <div className="text-[11px] text-fg-3 truncate">
                    {c.name} — {c.module_name}{c.description ? ` — ${c.description}` : ""}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      )}

      {showModuleResults && (
        <div
          className="absolute top-full left-0 right-0 z-50 mt-2 rounded-xl bg-card border border-line shadow-2xl overflow-hidden"
          style={{ pointerEvents: showModuleResults ? "auto" : "none" }}
        >
          {filtered.map((m) => (
            <button
              key={m.manifest.id}
              onClick={() => { onModuleSelect(m); setQuery(""); }}
              className="w-full flex items-center gap-3 px-4 py-3 hover:bg-card-hover transition-colors text-left border-b border-line/50 last:border-0"
            >
              <div className="w-8 h-8 rounded-lg bg-bg border border-line flex items-center justify-center text-fg-3 text-xs shrink-0">
                {m.manifest.name.charAt(0)}
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-[13px] text-fg font-medium truncate">{m.manifest.name}</div>
                <div className="text-[11px] text-fg-3 truncate">{m.manifest.description}</div>
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
