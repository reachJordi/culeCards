import { NavLink } from "react-router-dom";
import { api } from "../api";
import { useAsync } from "../lib/hooks";
import { num } from "../lib/format";
import type { AppInfo } from "../types";

type Item = { to: string; label: string; d: string; count?: number };

function Section({ title, items }: { title: string; items: Item[] }) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="px-3 pb-1.5 text-[11px] font-semibold tracking-[0.08em] text-mute uppercase">{title}</span>
      {items.map((it) => (
        <NavLink
          key={it.to}
          to={it.to}
          end={it.to === "/"}
          className={({ isActive }) =>
            `flex min-h-11 items-center gap-3 rounded-lg px-3 no-underline ${isActive ? "bg-garnet font-semibold text-white" : "font-medium text-soft hover:bg-chip"}`
          }
        >
          <svg
            aria-hidden
            viewBox="0 0 24 24"
            className="size-[18px] flex-none fill-none stroke-current"
            strokeWidth={1.8}
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d={it.d} />
          </svg>
          <span className="flex-1">{it.label}</span>
          {it.count !== undefined && it.count > 0 && <span className="text-xs text-sub">{num(it.count)}</span>}
        </NavLink>
      ))}
    </div>
  );
}

export default function Sidebar({ info }: { info: AppInfo | null }) {
  const { data: c } = useAsync(() => api.sidebarCounts(), []);
  const col: Item[] = [
    { to: "/", label: "Dashboard", d: "M3 3h8v10H3zM13 3h8v6h-8zM13 11h8v10h-8zM3 15h8v6H3z" },
    { to: "/biblioteca", label: "Biblioteca", count: c?.cards, d: "M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z" },
    { to: "/colecciones", label: "Colecciones", count: c?.collections, d: "M12 3l9 5-9 5-9-5zM3 12l9 5 9-5M3 16l9 5 9-5" },
    { to: "/repetidas", label: "Repetidas", count: c?.duplicates, d: "M8 8h12v12H8zM4 16V4h12" },
    {
      to: "/wantlist",
      label: "Wantlist",
      count: c?.wantlist,
      d: "M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z",
    },
  ];
  const cat: Item[] = [
    { to: "/jugadores", label: "Jugadores", count: c?.players, d: "M12 12a4 4 0 100-8 4 4 0 000 8zM4 21a8 8 0 0116 0" },
    {
      to: "/editoriales",
      label: "Editoriales",
      count: c?.publishers,
      d: "M4 21V5l8-2v18M12 9l8 2v10M2 21h20M7 8h2M7 12h2M7 16h2M15 14h2M15 17h2",
    },
  ];
  const sis: Item[] = [
    { to: "/informes", label: "Informes", d: "M4 20h16M7 16v-4M12 16V6M17 16v-7" },
    { to: "/economia", label: "Economía", d: "M3 17l6-6 4 4 8-8M15 7h6v6" },
    { to: "/configuracion", label: "Configuración", d: "M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M14 4v4M8 10v4M16 16v4" },
    {
      to: "/copias",
      label: "Copias de seguridad",
      d: "M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3zM4 6v6c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6",
    },
  ];
  return (
    <nav aria-label="Navegación principal" className="flex flex-col gap-5 px-3.5 py-5">
      <NavLink to="/" className="flex min-h-11 items-center gap-2.5 px-2 py-1 text-ink no-underline">
        <span aria-hidden className="flex h-8 w-[26px] flex-col overflow-hidden rounded-[5px]">
          <span className="flex flex-1">
            <span className="flex-1 bg-blue" />
            <span className="flex-1 bg-garnet" />
            <span className="flex-1 bg-blue" />
          </span>
          <span className="h-[5px] bg-gold" />
        </span>
        <span className="font-display text-lg font-extrabold tracking-[0.04em]">CULÉ CARDS</span>
      </NavLink>
      <Section title="Colección" items={col} />
      <Section title="Catálogo" items={cat} />
      <Section title="Gestión y sistema" items={sis} />
      <div className="mt-2 flex flex-col gap-2 rounded-[10px] border border-line bg-bg px-3 py-3.5">
        <div className="flex items-center gap-2 text-[13px] font-semibold">
          <span aria-hidden className="size-2 rounded-full bg-pos" />
          <span>Datos 100 % locales</span>
        </div>
        <span className="text-xs text-sub">Sin conexión · sin telemetría</span>
        <span className="text-xs text-sub">{info?.portable ? "Modo portable" : "Instalación por usuario"}</span>
        <span className="text-xs text-mute">
          v{info?.version ?? "…"} · esquema BD {info?.schemaVersion ?? "…"}
        </span>
      </div>
    </nav>
  );
}
