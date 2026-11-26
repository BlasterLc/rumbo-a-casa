import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { LocaleProvider, useIdioma } from '../i18n/LocaleContext';
import { SesionProvider, useSesion } from './SesionContext';
import * as chatClient from '../api/chatClient';
import { PERFIL_DESCONOCIDO } from '../types/dominio';
import { FOLIO_DEMO } from '../lib/perfilDemo';
import type { ResultadoPrograma } from '../types/dominio';

function resultado(programa: ResultadoPrograma['programa'], estado: ResultadoPrograma['estado']): ResultadoPrograma {
  return { programa, estado, motivo: '', regla: { decreto: '', fuente: '', fechaConsulta: '' } };
}

const LOS_4_FALTA_DATO: ResultadoPrograma[] = [
  resultado('DS49', 'falta_dato'),
  resultado('DS1', 'falta_dato'),
  resultado('DS19', 'falta_dato'),
  resultado('DS52', 'falta_dato'),
];

function Sonda() {
  const s = useSesion();
  const { cambiarIdioma } = useIdioma();
  return (
    <div>
      <div data-testid="transcript-length">{s.transcript.length}</div>
      <div data-testid="eventos-length">{s.eventos.length}</div>
      <div data-testid="error">{s.error?.codigo ?? ''}</div>
      <button onClick={() => s.enviarTurno('Hola')}>enviar</button>
      <button onClick={() => s.borrarDatos()}>borrar</button>
      <button onClick={() => cambiarIdioma('en')}>en</button>
      <button onClick={() => cambiarIdioma('es')}>es</button>
      <button onClick={() => s.activarDemo()}>demo</button>
      <button onClick={() => s.salirDemo()}>salir</button>
      <button onClick={() => s.marcarDocumento('DS49:Otro', true)}>marcar</button>
      <button onClick={() => s.guardarFolio('OTRO-1')}>folio-demo</button>
      <div data-testid="tiene-propia">{String(s.tieneSesionPropia)}</div>
      <pre data-testid="estado-json">{JSON.stringify({ transcript: s.transcript, eventos: s.eventos, resultados: s.resultados })}</pre>
      <div data-testid="folio">{s.seguimiento.folio ?? ''}</div>
      <div data-testid="etapa">{s.seguimiento.etapa}</div>
      <div data-testid="docs-listos">{Object.values(s.documentosListos).filter(Boolean).length}</div>
      <div data-testid="programas-plan">{s.plan.length}</div>
    </div>
  );
}

function conProveedores() {
  return render(
    <LocaleProvider>
      <SesionProvider>
        <Sonda />
      </SesionProvider>
    </LocaleProvider>,
  );
}

describe('SesionProvider', () => {
  beforeEach(() => window.localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  it('genera un sessionId nuevo en la primera visita y lo guarda', () => {
    conProveedores();
    expect(window.localStorage.getItem('rumbo-sesion')).toBeTruthy();
  });

  it('al enviar un turno, agrega el mensaje de la persona y luego la respuesta del agente', async () => {
    vi.spyOn(chatClient, 'enviarMensaje').mockResolvedValue({
      ok: true,
      respuesta: 'Hola, ¿en qué región vives?',
      perfil: PERFIL_DESCONOCIDO,
      resultados: [],
      plan: [],
    });
    conProveedores();
    await userEvent.click(screen.getByRole('button', { name: 'enviar' }));
    await waitFor(() => expect(screen.getByTestId('transcript-length')).toHaveTextContent('2'));
  });

  it('al enviar un turno manda el idioma activo de la interfaz al backend', async () => {
    window.localStorage.setItem('rumbo-idioma', 'en');
    const espia = vi.spyOn(chatClient, 'enviarMensaje').mockResolvedValue({
      ok: true,
      respuesta: 'Hi, which region do you live in?',
      perfil: PERFIL_DESCONOCIDO,
      resultados: [],
      plan: [],
    });
    conProveedores();
    await userEvent.click(screen.getByRole('button', { name: 'enviar' }));
    await waitFor(() => expect(espia).toHaveBeenCalledTimes(1));
    expect(espia).toHaveBeenCalledWith(expect.any(String), 'Hola', 'en');
  });

  it('un error del backend queda expuesto, nunca se pierde en silencio', async () => {
    vi.spyOn(chatClient, 'enviarMensaje').mockResolvedValue({
      ok: false,
      status: 503,
      codigo: 'asistente_no_disponible',
      mensaje: 'El asistente no está disponible en este momento. Puedes probar el modo demo.',
    });
    conProveedores();
    await userEvent.click(screen.getByRole('button', { name: 'enviar' }));
    await waitFor(() => expect(screen.getByTestId('error')).toHaveTextContent('asistente_no_disponible'));
  });

  it('borrar los datos limpia localStorage y arranca una sesión nueva', async () => {
    conProveedores();
    const idAntes = JSON.parse(window.localStorage.getItem('rumbo-sesion')!).sessionId;
    await userEvent.click(screen.getByRole('button', { name: 'borrar' }));
    await waitFor(() => {
      const idDespues = JSON.parse(window.localStorage.getItem('rumbo-sesion')!).sessionId;
      expect(idDespues).not.toBe(idAntes);
    });
  });

  it('el primer turno, con los 4 programas en "falta_dato", no genera ningún sello: no es una decisión, es el punto de partida', async () => {
    vi.spyOn(chatClient, 'enviarMensaje').mockResolvedValue({
      ok: true,
      respuesta: 'Cuéntame de tu familia.',
      perfil: PERFIL_DESCONOCIDO,
      resultados: LOS_4_FALTA_DATO,
      plan: [],
    });
    conProveedores();
    await userEvent.click(screen.getByRole('button', { name: 'enviar' }));
    await waitFor(() => expect(screen.getByTestId('transcript-length')).toHaveTextContent('2'));
    expect(screen.getByTestId('eventos-length')).toHaveTextContent('0');
  });

  it('cuando un programa pasa de "falta_dato" a una decisión real, sí genera un sello', async () => {
    const espia = vi
      .spyOn(chatClient, 'enviarMensaje')
      .mockResolvedValueOnce({
        ok: true,
        respuesta: 'Cuéntame de tu familia.',
        perfil: PERFIL_DESCONOCIDO,
        resultados: LOS_4_FALTA_DATO,
        plan: [],
      })
      .mockResolvedValueOnce({
        ok: true,
        respuesta: 'Calificas para DS19.',
        perfil: PERFIL_DESCONOCIDO,
        resultados: [
          resultado('DS49', 'falta_dato'),
          resultado('DS1', 'falta_dato'),
          resultado('DS19', 'elegible'),
          resultado('DS52', 'no_elegible'),
        ],
        plan: [],
      });
    conProveedores();
    await userEvent.click(screen.getByRole('button', { name: 'enviar' }));
    await waitFor(() => expect(espia).toHaveBeenCalledTimes(1));
    await userEvent.click(screen.getByRole('button', { name: 'enviar' }));
    await waitFor(() => expect(espia).toHaveBeenCalledTimes(2));
    // Solo DS19 (a elegible) y DS52 (a no_elegible) son decisiones nuevas; los dos que
    // siguen en falta_dato no deberían sumar un segundo sello.
    expect(screen.getByTestId('eventos-length')).toHaveTextContent('2');
  });

  it('el modo demo deja un folio ficticio, la etapa "postulé" y un documento listo por programa', async () => {
    conProveedores();
    await userEvent.click(screen.getByRole('button', { name: 'demo' }));
    expect(screen.getByTestId('folio')).toHaveTextContent(FOLIO_DEMO);
    expect(screen.getByTestId('etapa')).toHaveTextContent('postule');
    const programas = Number(screen.getByTestId('programas-plan').textContent);
    expect(programas).toBeGreaterThan(0);
    expect(screen.getByTestId('docs-listos')).toHaveTextContent(String(programas));
  });


  const estadoJson = () => JSON.parse(screen.getByTestId('estado-json').textContent ?? '{}');

  it('el modo demo deja la conversación completa: aviso, y luego cada mensaje de la familia con su respuesta', async () => {
    conProveedores();
    await userEvent.click(screen.getByRole('button', { name: 'demo' }));
    const { transcript, resultados } = estadoJson();
    expect(transcript.map((t: { autor: string }) => t.autor)).toEqual([
      'agente', 'persona', 'agente', 'persona', 'agente', 'persona', 'agente', 'persona', 'agente',
    ]);
    expect(transcript[1].texto).toMatch(/familia de 4 en Santiago/);
    expect(transcript.at(-1).texto).toMatch(/No calificas a DS1/);
    expect(resultados.map((r: { programa: string }) => r.programa)).toEqual(['DS49', 'DS19', 'DS52', 'DS1']);
    const ids = transcript.map((t: { id: string }) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('activar el demo dos veces no repite los sellos ni la conversación', async () => {
    conProveedores();
    await userEvent.click(screen.getByRole('button', { name: 'demo' }));
    await userEvent.click(screen.getByRole('button', { name: 'demo' }));
    const { eventos, transcript } = estadoJson();
    expect(eventos).toHaveLength(4);
    expect(transcript).toHaveLength(9);
  });

  it('si cambias de idioma con el demo activo, la conversación y los resultados pasan al nuevo idioma', async () => {
    conProveedores();
    await userEvent.click(screen.getByRole('button', { name: 'demo' }));
    await userEvent.click(screen.getByRole('button', { name: 'en' }));
    const { transcript, resultados } = estadoJson();
    expect(transcript[1].texto).toMatch(/family of 4 in Santiago/);
    expect(transcript.at(-1).texto).toMatch(/You don't qualify for DS1/);
    expect(resultados.find((r: { programa: string }) => r.programa === 'DS1').motivo).not.toMatch(/No alcanza el ahorro/);
    expect(transcript).toHaveLength(9);
    await userEvent.click(screen.getByRole('button', { name: 'es' }));
    expect(estadoJson().transcript.at(-1).texto).toMatch(/No calificas a DS1/);
  });

  it('si localStorage lanza (modo privado), la sesión sigue funcionando en memoria', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    expect(() => conProveedores()).not.toThrow();
  });
});

const SESION_PROPIA = {
  sessionId: 'propia-1',
  transcript: [{ id: '1', autor: 'persona', texto: 'Tengo 45 UF' }],
  eventos: [],
  perfil: { ...PERFIL_DESCONOCIDO, ahorroUF: 45 },
  resultados: [resultado('DS49', 'elegible')],
  plan: [],
  documentosListos: { 'DS49:Cédula': true },
  seguimiento: { etapa: 'postule', folio: 'MI-123' },
  esDemo: false,
};
const sembrar = (valor: unknown = SESION_PROPIA) => window.localStorage.setItem('rumbo-sesion', JSON.stringify(valor));
const leer = (clave: string) => JSON.parse(window.localStorage.getItem(clave) ?? 'null');
const pulsar = (nombre: string) => userEvent.click(screen.getByRole('button', { name: nombre }));

describe('SesionProvider: el demo no toca la sesión propia', () => {
  beforeEach(() => window.localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  it('activar y salir deja la sesión propia idéntica', async () => {
    sembrar();
    conProveedores();
    await pulsar('demo');
    expect(screen.getByTestId('folio')).toHaveTextContent(FOLIO_DEMO);
    expect(leer('rumbo-sesion')).toEqual(SESION_PROPIA);
    await pulsar('salir');
    expect(screen.getByTestId('folio')).toHaveTextContent('MI-123');
    expect(leer('rumbo-sesion')).toEqual(SESION_PROPIA);
    expect(leer('rumbo-demo')).toBeNull();
  });

  it('marcar documentos y folio en el demo cambia solo el demo', async () => {
    sembrar();
    conProveedores();
    await pulsar('demo');
    await pulsar('marcar');
    await pulsar('folio-demo');
    expect(leer('rumbo-demo').seguimiento.folio).toBe('OTRO-1');
    expect(leer('rumbo-demo').documentosListos['DS49:Otro']).toBe(true);
    expect(leer('rumbo-sesion')).toEqual(SESION_PROPIA);
  });

  it('recargar mantiene el demo, y salir devuelve la sesión propia', async () => {
    sembrar();
    const primera = conProveedores();
    await pulsar('demo');
    primera.unmount();
    conProveedores();
    expect(screen.getByTestId('folio')).toHaveTextContent(FOLIO_DEMO);
    await pulsar('salir');
    expect(screen.getByTestId('folio')).toHaveTextContent('MI-123');
  });

  it('borrar los datos borra la sesión propia y el demo', async () => {
    sembrar();
    conProveedores();
    await pulsar('demo');
    await pulsar('borrar');
    expect(leer('rumbo-demo')).toBeNull();
    expect(leer('rumbo-sesion').transcript).toEqual([]);
    expect(screen.getByTestId('tiene-propia')).toHaveTextContent('false');
  });

  it('tieneSesionPropia no cuenta la conversación del demo', async () => {
    conProveedores();
    await pulsar('demo');
    expect(screen.getByTestId('tiene-propia')).toHaveTextContent('false');
  });

  // La versión anterior ponía el demo encima de la sesión: conservaba el identificador y los turnos
  // reales, y marcaba con `demo` los ficticios.
  const turnoDemo = { id: 'd1', autor: 'agente', texto: 'Activamos el modo demo', demo: true };

  it('de una sesión en demo de la versión anterior recupera el identificador y los turnos propios', () => {
    sembrar({ ...SESION_PROPIA, esDemo: true, transcript: [...SESION_PROPIA.transcript, turnoDemo] });
    conProveedores();
    const propia = leer('rumbo-sesion');
    expect(propia.sessionId).toBe('propia-1');
    expect(propia.transcript).toEqual(SESION_PROPIA.transcript);
    expect(propia.esDemo).toBe(false);
    // El perfil, los documentos y el folio guardados eran los ficticios: no pasan a la propia.
    expect(propia.resultados).toEqual([]);
    expect(propia.documentosListos).toEqual({});
    expect(propia.seguimiento.folio).toBeUndefined();
    expect(screen.getByTestId('tiene-propia')).toHaveTextContent('true');
    expect(leer('rumbo-demo').esDemo).toBe(true);
    expect(leer('rumbo-demo').sessionId).not.toBe('propia-1');
  });

  it('una sesión anterior con solo turnos de demo no cuenta como conversación propia', () => {
    sembrar({ ...SESION_PROPIA, esDemo: true, transcript: [turnoDemo] });
    conProveedores();
    expect(leer('rumbo-sesion').transcript).toEqual([]);
    expect(screen.getByTestId('tiene-propia')).toHaveTextContent('false');
  });

  it('una sesión anterior en demo y sin conversación guardada no rompe la app', () => {
    sembrar({ esDemo: true });
    conProveedores();
    expect(leer('rumbo-sesion').transcript).toEqual([]);
    expect(leer('rumbo-sesion').sessionId).toEqual(expect.any(String));
    expect(leer('rumbo-demo')).toBeNull();
  });

  it.each(['no es json', '{}', '{"esDemo":true}'])('ignora un rumbo-demo inválido: %s', (bruto) => {
    sembrar();
    window.localStorage.setItem('rumbo-demo', bruto);
    conProveedores();
    expect(screen.getByTestId('folio')).toHaveTextContent('MI-123');
  });

  it('ignora un rumbo-demo al que le faltan los documentos: las pantallas se romperían al leerlos', () => {
    sembrar();
    window.localStorage.setItem('rumbo-demo', JSON.stringify({
      esDemo: true, transcript: [], eventos: [], resultados: [], plan: [], perfil: {}, seguimiento: {},
    }));
    conProveedores();
    expect(screen.getByTestId('folio')).toHaveTextContent('MI-123');
  });

  it('cambiar de idioma con el demo activo no toca la sesión propia', async () => {
    sembrar();
    conProveedores();
    await pulsar('demo');
    await pulsar('en');
    expect(leer('rumbo-sesion')).toEqual(SESION_PROPIA);
  });

  it('con localStorage bloqueado, entrar y salir del demo conserva la sesión en memoria', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('QuotaExceededError'); });
    vi.spyOn(chatClient, 'enviarMensaje').mockResolvedValue({
      ok: true, respuesta: 'Anotado.', perfil: PERFIL_DESCONOCIDO, resultados: [], plan: [],
    });
    conProveedores();
    await pulsar('enviar');
    await pulsar('demo');
    await pulsar('salir');
    expect(screen.getByTestId('transcript-length')).toHaveTextContent('2');
  });

  it('una respuesta que llega con el demo activo queda en la sesión propia', async () => {
    let responder!: (r: chatClient.ChatResultado) => void;
    vi.spyOn(chatClient, 'enviarMensaje').mockReturnValue(new Promise((ok) => { responder = ok; }));
    conProveedores();
    await pulsar('enviar');
    await pulsar('demo');
    responder({ ok: true, respuesta: 'Anotado.', perfil: PERFIL_DESCONOCIDO, resultados: [], plan: [] });
    await waitFor(() => expect(leer('rumbo-sesion').transcript).toHaveLength(2));
    expect(screen.getByTestId('transcript-length')).toHaveTextContent('9');
  });
});
