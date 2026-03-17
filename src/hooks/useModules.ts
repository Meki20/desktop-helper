import { useState, useEffect, useCallback } from "react";
import { safeInvoke } from "@/lib/tauri";
import type { InstalledModule } from "@/types/module";

function trustRank(t: InstalledModule["manifest"]["trustTier"]): number {
  // Stable + sensible: official/verified first, then community, then local
  return t === "official" ? 0 : t === "verified" ? 1 : t === "community" ? 2 : 3;
}

function sortModules(list: InstalledModule[]): InstalledModule[] {
  return [...list].sort((a, b) => {
    const ta = trustRank(a.manifest.trustTier);
    const tb = trustRank(b.manifest.trustTier);
    if (ta !== tb) return ta - tb;
    const na = a.manifest.name.toLowerCase();
    const nb = b.manifest.name.toLowerCase();
    if (na !== nb) return na < nb ? -1 : 1;
    return a.manifest.id < b.manifest.id ? -1 : a.manifest.id > b.manifest.id ? 1 : 0;
  });
}

export function useModules() {
  const [modules, setModules] = useState<InstalledModule[]>([]);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    try {
      const result = await safeInvoke<InstalledModule[]>("list_modules");
      setModules(sortModules(result ?? []));
    } catch (err) {
      console.error("Failed to load modules:", err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  return { modules, loading, refresh };
}
