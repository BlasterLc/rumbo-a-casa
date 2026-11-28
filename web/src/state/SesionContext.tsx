import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { enviarMensaje, type ChatError } from '../api/chatClient';
import { useIdioma, useT } from '../i18n/LocaleContext';
import { FOLIO_DEMO } from '../lib/perfilDemo';
import {
  PERFIL_DESCONOCIDO,
  construirDemo,
  type Demo,
  type Perfil,
  type ResultadoPrograma,
  type PlanPrograma,
  type Programa,
  type EstadoElegibilidad as EstadoBackend,
} from '../types/dominio';

export interface TurnoChat {
  id: string;
  autor: 'agente' | 'persona';
  texto: string;
  dictado?: boolean;
}

export interface EventoSello {
  id: string;
  programa: Programa;
  estado: EstadoBackend;
}

export interface EstadoSeguimiento {
  etapa: 'papeles' | 'postule' | 'evaluacion' | 'resultado';
  folio?: string;
}

export interface EstadoSesion {
  sessionId: string;
  transcript: TurnoChat[];
  eventos: EventoSello[];
  perfil: Perfil;
  resultados: ResultadoPrograma[];
  plan: PlanPrograma[];
  documentosListos: Record<string, boolean>;
  seguimiento: EstadoSeguimiento;
  esDemo: boolean;
}

// La sesión de la familia y la del demo se guardan aparte: el demo nunca escribe sobre la propia.
const CLAVE_PROPIA = 'rumbo-sesion';
const CLAVE_DEMO = 'rumbo-demo';

function crearId(): string {
  return typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2);
}

function sesionNueva(): EstadoSesion {
  return {
    sessionId: crearId(),
    transcript: [],
    eventos: [],
    perfil: PERFIL_DESCONOCIDO,
    resultados: [],
    plan: [],
    documentosListos: {},
    seguimiento: { etapa: 'papeles' },
    esDemo: false,
  };
}

function leerStorage(clave: string): EstadoSesion | undefined {
  try {
    const bruto = window.localStorage.getItem(clave);
    return bruto ? (JSON.parse(bruto) as EstadoSesion) : undefined;
  } catch {
    return undefined;
  }
}

function escribirStorage(clave: string, estado: EstadoSesion) {
  try {
    window.localStorage.setItem(clave, JSON.stringify(estado));
  } catch {
    // localStorage bloqueado (modo privado, cuotas): la sesión sigue en memoria, sin persistir.
  }
}

function quitarStorage(clave: string) {
  try {
    window.localStorage.removeItem(clave);
  } catch {
    // nada que limpiar si localStorage no está disponible
  }
}

const esObjeto = (valor: unknown) => typeof valor === 'object' && valor !== null;

/** Las pantallas leen estos campos sin comprobarlos: un demo guardado a medias se descarta. */
function esDemoValido(estado: EstadoSesion | undefined): estado is EstadoSesion {
  return (
    estado?.esDemo === true &&
    [estado.transcript, estado.eventos, estado.resultados, estado.plan].every(Array.isArray) &&
    esObjeto(estado.perfil) &&
    esObjeto(estado.documentosListos) &&
    esObjeto(estado.seguimiento)
  );
}

/**
 * La versión anterior ponía el demo encima de la sesión: conservaba el identificador y los turnos
 * reales, y marcaba con `demo` los ficticios. Aquí se separan. El perfil, los documentos y el folio
 * guardados eran los del demo; el perfil vuelve del servidor con el siguiente mensaje, si lo tenía.
 */
function separarSesionAnterior(anterior: EstadoSesion): { propia: EstadoSesion; demo: EstadoSesion } {
  const turnos: (TurnoChat & { demo?: boolean })[] = Array.isArray(anterior.transcript) ? anterior.transcript : [];
  const nueva = sesionNueva();
  return {
    propia: {
      ...nueva,
      sessionId: anterior.sessionId ?? nueva.sessionId,
      transcript: turnos.filter((turno) => !turno.demo),
    },
    demo: { ...anterior, sessionId: crearId(), transcript: turnos.filter((turno) => turno.demo) },
  };
}

function cargarSesiones(): { propia: EstadoSesion; demo: EstadoSesion | undefined } {
  const guardada = leerStorage(CLAVE_PROPIA);
  const { propia, demo } = guardada?.esDemo
    ? separarSesionAnterior(guardada)
    : { propia: guardada ?? sesionNueva(), demo: leerStorage(CLAVE_DEMO) };
  return { propia, demo: esDemoValido(demo) ? demo : undefined };
}

/** Los campos de `EstadoSesion` son los del demo cuando está activo, y si no los de la sesión propia. */
export interface SesionContextValue extends EstadoSesion {
  tieneSesionPropia: boolean;
  cargando: boolean;
  error?: ChatError;
  enviarTurno: (mensaje: string) => Promise<void>;
  activarDemo: () => void;
  salirDemo: () => void;
  marcarDocumento: (clave: string, listo: boolean) => void;
  marcarEtapa: (etapa: EstadoSeguimiento['etapa']) => void;
  guardarFolio: (folio: string) => void;
  borrarDatos: () => void;
}

const SesionContext = createContext<SesionContextValue | undefined>(undefined);

/** Requiere montarse dentro de `<LocaleProvider>` (Task 2) — usa `useT()` para el mensaje de
 * "modo demo activado" que agrega a la transcripción. */
export function SesionProvider({ children }: { children: ReactNode }) {
  const t = useT();
  const { idioma } = useIdioma();
  const [iniciales] = useState(cargarSesiones);
  const [propia, setPropia] = useState<EstadoSesion>(iniciales.propia);
  const [demo, setDemo] = useState<EstadoSesion | undefined>(iniciales.demo);
  const [cargando, setCargando] = useState(false);
  const [error, setError] = useState<ChatError | undefined>();

  useEffect(() => {
    escribirStorage(CLAVE_PROPIA, propia);
  }, [propia]);

  useEffect(() => {
    if (demo) escribirStorage(CLAVE_DEMO, demo);
    else quitarStorage(CLAVE_DEMO);
  }, [demo]);

  const enviarTurno = async (mensaje: string) => {
    const idPersona = crearId();
    setPropia((prev) => ({
      ...prev,
      transcript: [...prev.transcript, { id: idPersona, autor: 'persona', texto: mensaje }],
    }));
    setCargando(true);
    setError(undefined);
    const resultado = await enviarMensaje(propia.sessionId, mensaje, idioma);
    setCargando(false);
    if (!resultado.ok) {
      setError(resultado);
      return;
    }
    setPropia((prev) => {
      // "falta_dato" no es una decisión, es el punto de partida: no se sella. Solo se sella
      // cuando el motor de reglas llega a un veredicto nuevo (elegible o no_elegible).
      const eventosNuevos: EventoSello[] = resultado.resultados
        .filter((r) => r.estado !== 'falta_dato')
        .filter((r) => prev.resultados.find((p) => p.programa === r.programa)?.estado !== r.estado)
        .map((r) => ({ id: crearId(), programa: r.programa, estado: r.estado }));
      return {
        ...prev,
        transcript: [...prev.transcript, { id: crearId(), autor: 'agente', texto: resultado.respuesta }],
        eventos: [...prev.eventos, ...eventosNuevos],
        perfil: resultado.perfil,
        resultados: resultado.resultados,
        plan: resultado.plan,
      };
    });
  };

  const turnosDemo = (guion: Demo): TurnoChat[] => [
    { id: crearId(), autor: 'agente', texto: t.pantallas.entrevista.mensajeDemoActivado },
    ...guion.pasos.flatMap((paso): TurnoChat[] => [
      { id: crearId(), autor: 'persona', texto: paso.usuario },
      { id: crearId(), autor: 'agente', texto: paso.respuesta },
    ]),
  ];

  // Los textos del demo se generan en el idioma activo: si este cambia con el demo puesto, se regeneran.
  useEffect(() => {
    setDemo((prev) => {
      if (!prev) return prev;
      const guion = construirDemo(idioma);
      const { perfil, resultados, plan } = guion.pasos[guion.pasos.length - 1];
      return { ...prev, perfil, resultados, plan, transcript: turnosDemo(guion) };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [idioma]);

  const activarDemo = () => {
    const guion = construirDemo(idioma);
    const { perfil, resultados, plan } = guion.pasos[guion.pasos.length - 1];
    setDemo({
      ...sesionNueva(),
      esDemo: true,
      perfil,
      resultados,
      plan,
      // Demo de punta a punta: un documento por programa ya listo y una postulación de ejemplo
      // enviada con folio ficticio, para ver el Plan, los Documentos y el Seguimiento con datos.
      documentosListos: Object.fromEntries(
        plan.filter((p) => p.documentos.length > 0).map((p) => [`${p.programa}:${p.documentos[0].nombre}`, true]),
      ),
      seguimiento: { etapa: 'postule', folio: FOLIO_DEMO },
      eventos: resultados
        .filter((r) => r.estado !== 'falta_dato')
        .map((r) => ({ id: crearId(), programa: r.programa, estado: r.estado })),
      transcript: turnosDemo(guion),
    });
    setError(undefined);
  };

  const salirDemo = () => {
    setDemo(undefined);
    setError(undefined);
  };

  // Lo que la persona marca va a la sesión que está viendo.
  const actualizarVisible = (cambio: (prev: EstadoSesion) => EstadoSesion) => {
    if (demo) setDemo((prev) => prev && cambio(prev));
    else setPropia(cambio);
  };

  const marcarDocumento = (clave: string, listo: boolean) => {
    actualizarVisible((prev) => ({ ...prev, documentosListos: { ...prev.documentosListos, [clave]: listo } }));
  };

  const marcarEtapa = (etapa: EstadoSeguimiento['etapa']) => {
    actualizarVisible((prev) => ({ ...prev, seguimiento: { ...prev.seguimiento, etapa } }));
  };

  const guardarFolio = (folio: string) => {
    actualizarVisible((prev) => ({ ...prev, seguimiento: { ...prev.seguimiento, folio } }));
  };

  const borrarDatos = () => {
    quitarStorage(CLAVE_PROPIA);
    quitarStorage(CLAVE_DEMO);
    setPropia(sesionNueva());
    setDemo(undefined);
    setError(undefined);
  };

  return (
    <SesionContext.Provider
      value={{
        ...(demo ?? propia),
        esDemo: Boolean(demo),
        tieneSesionPropia: Boolean(propia.transcript?.length),
        cargando,
        error,
        enviarTurno,
        activarDemo,
        salirDemo,
        marcarDocumento,
        marcarEtapa,
        guardarFolio,
        borrarDatos,
      }}
    >
      {children}
    </SesionContext.Provider>
  );
}

export function useSesion(): SesionContextValue {
  const ctx = useContext(SesionContext);
  if (!ctx) throw new Error('useSesion debe usarse dentro de <SesionProvider>');
  return ctx;
}
