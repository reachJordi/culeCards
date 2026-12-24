import { createContext, useContext, useEffect, useState } from "react";
import { errorText } from "../api";

/** Contador global que se incrementa tras cada cambio de datos para refrescar vistas. */
export const DataVersionCtx = createContext<{ version: number; bump: () => void }>({ version: 0, bump: () => {} });
export const useDataVersion = () => useContext(DataVersionCtx);

export function useAsync<T>(fn: () => Promise<T>, deps: unknown[]) {
  const { version } = useDataVersion();
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let alive = true;
    setLoading(true);
    fn()
      .then((d) => {
        if (alive) {
          setData(d);
          setError(null);
        }
      })
      .catch((e) => alive && setError(errorText(e)))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, version]);
  return { data, error, loading, setData };
}

export function useDebounced<T>(value: T, ms = 200): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}
