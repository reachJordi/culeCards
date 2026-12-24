import { useCallback, useEffect, useMemo, useState } from "react";
import { HashRouter, Route, Routes, useLocation } from "react-router-dom";
import Sidebar from "./Sidebar";
import { api } from "../api";
import { DataVersionCtx } from "../lib/hooks";
import { DataDirCtx } from "../lib/photos";
import { ConfirmProvider, ToastProvider, useToast } from "../components/ui";
import { listen } from "@tauri-apps/api/event";
import type { AppInfo } from "../types";
import Dashboard from "../pages/Dashboard";
import Biblioteca from "../pages/Biblioteca";
import Carta from "../pages/Carta";
import Colecciones from "../pages/Colecciones";
import Jugadores from "../pages/Jugadores";
import Editoriales from "../pages/Editoriales";
import Configuracion from "../pages/Configuracion";
import Copias from "../pages/Copias";
import Importar from "../pages/Importar";
import Repetidas from "../pages/Repetidas";
import Wantlist from "../pages/Wantlist";
import Economia from "../pages/Economia";
import Informes from "../pages/Informes";

/** Aviso cuando termina la copia automática del arranque. */
function AutoBackupNotice() {
  const toast = useToast();
  useEffect(() => {
    const un = listen<{ ok: boolean; error: string | null }>("backup-auto", (e) => {
      if (e.payload.ok) toast("Copia automática creada y verificada");
      else toast(`La copia automática falló: ${e.payload.error ?? "error desconocido"}`, "error");
    });
    return () => {
      un.then((f) => f());
    };
  }, [toast]);
  return null;
}

function ScrollTop() {
  const { pathname } = useLocation();
  useEffect(() => {
    document.getElementById("main")?.scrollTo(0, 0);
  }, [pathname]);
  return null;
}

export default function App() {
  const [version, setVersion] = useState(0);
  const bump = useCallback(() => setVersion((v) => v + 1), []);
  const ctx = useMemo(() => ({ version, bump }), [version, bump]);
  const [info, setInfo] = useState<AppInfo | null>(null);
  useEffect(() => {
    api.appInfo().then(setInfo).catch(() => setInfo(null));
  }, [version]);

  return (
    <DataVersionCtx.Provider value={ctx}>
      <DataDirCtx.Provider value={info?.dataDir ?? null}>
      <ToastProvider>
        <ConfirmProvider>
          <HashRouter>
            <ScrollTop />
            <AutoBackupNotice />
            <div className="flex h-full">
              <aside className="w-[232px] flex-none overflow-y-auto border-r border-line bg-side">
                <Sidebar info={info} />
              </aside>
              <main id="main" className="min-w-0 flex-1 overflow-y-auto">
                <div className="mx-auto flex max-w-[1600px] flex-col gap-6 px-8 pt-7 pb-10">
                  <Routes>
                    <Route path="/" element={<Dashboard />} />
                    <Route path="/biblioteca" element={<Biblioteca />} />
                    <Route path="/carta/:id" element={<Carta />} />
                    <Route path="/colecciones" element={<Colecciones />} />
                    <Route path="/jugadores" element={<Jugadores />} />
                    <Route path="/editoriales" element={<Editoriales />} />
                    <Route path="/configuracion" element={<Configuracion info={info} />} />
                    <Route path="/repetidas" element={<Repetidas />} />
                    <Route path="/wantlist" element={<Wantlist />} />
                    <Route path="/informes" element={<Informes />} />
                    <Route path="/economia" element={<Economia />} />
                    <Route path="/copias" element={<Copias />} />
                    <Route path="/importar" element={<Importar />} />
                    <Route path="*" element={<Dashboard />} />
                  </Routes>
                </div>
              </main>
            </div>
          </HashRouter>
        </ConfirmProvider>
      </ToastProvider>
      </DataDirCtx.Provider>
    </DataVersionCtx.Provider>
  );
}
