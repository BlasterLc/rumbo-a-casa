/**
 * Mide qué pierde una familia cuando el modelo falla, con el mismo guion antes y después del arreglo.
 * Real: handler, motor de reglas y web (copia local). Falso: Bedrock y la tabla (en memoria).
 *
 * Uso: node --import <repo>/node_modules/tsx/dist/loader.mjs measure.mts <repo> <salida> <url>
 */
import { createRequire } from 'node:module';

const copia = process.argv[2];
const salida = process.argv[3];
const base = process.argv[4];
const { crearHandler } = await import(`${copia}/backend/src/handler.ts`);
const { RepositorioEnMemoria } = await import(`${copia}/backend/src/chat/sesion-repositorio.ts`);
const { SIN_LIMITE } = await import(`${copia}/backend/src/chat/limite-global.ts`);
const { chromium } = createRequire(`${copia}/web/package.json`)('playwright');

const usar = (name: string, input: object) => ({
  stopReason: 'tool_use',
  output: { message: { role: 'assistant', content: [{ toolUse: { toolUseId: `${name}-${Math.random()}`, name, input } }] } },
});
const decir = (text: string) => ({ stopReason: 'end_turn', output: { message: { role: 'assistant', content: [{ text }] } } });
const caida = () => Object.assign(new Error('falla provocada'), { name: 'TimeoutError' });

const familia = {
  postulanteEdad: 34, region: 'Metropolitana', zonaEspecial: 'ninguna', tramoRSH: 40, tienePropiedad: false,
  ahorroUF: 12, antiguedadCuentaAhorroMeses: 20, ingresoFamiliarMensualUF: 18,
  integrantesGrupoFamiliar: [{ edad: 8, discapacidadCertificada: false }],
  excepcionPostulacionIndividualDS49: false, subsidioPrevio: 'ninguno', objetivo: 'comprar',
};
// Turno 1 responde bien. Turno 2 registra un dato nuevo y falla al explicar. Turno 3 falla de entrada.
const guion = [usar('actualizar_perfil', familia), decir('Done, I checked your four programs.'),
  usar('actualizar_perfil', { ahorroUF: 120 }), caida(), caida()];

const repositorio = new RepositorioEnMemoria();
const handler = crearHandler(
  () => ({
    repositorio, modelId: 'falso', limite: SIN_LIMITE,
    invocar: async () => { const paso = guion.shift(); if (!paso || paso instanceof Error) throw paso ?? caida(); return paso; },
  }),
  () => async () => new Uint8Array(),
  () => SIN_LIMITE,
);

const navegador = await chromium.launch();
const pagina = await navegador.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, locale: 'en-US' });
await pagina.addInitScript(() => localStorage.setItem('rumbo-idioma', 'en'));
const respuestas: { status: number; claves: string[] }[] = [];
let sessionId = '';
await pagina.route('**/api/chat', async (ruta: any) => {
  const cuerpo = ruta.request().postData();
  sessionId = JSON.parse(cuerpo).sessionId;
  const r = await handler({ rawPath: '/api/chat', body: cuerpo, isBase64Encoded: false, requestContext: { http: { method: 'POST' } } });
  respuestas.push({ status: r.statusCode, claves: Object.keys(JSON.parse(r.body)) });
  await ruta.fulfill({ status: r.statusCode, contentType: 'application/json', body: r.body });
});

const estado = () => pagina.evaluate(() => JSON.parse(localStorage.getItem('rumbo-sesion') ?? 'null'));
const resumen = (e: any) => e && ({
  esDemo: e.esDemo, edad: e.perfil.postulanteEdad, ahorroUF: e.perfil.ahorroUF,
  veredictos: e.resultados.map((r: any) => `${r.programa}:${r.estado}`).join(' '),
  documentosListos: Object.keys(e.documentosListos).filter((k) => e.documentosListos[k]),
  folio: e.seguimiento.folio ?? null, etapa: e.seguimiento.etapa, turnos: e.transcript.length,
});
const foto = (n: string) => pagina.screenshot({ path: `${salida}/${n}.png` });
const enviar = async (texto: string) => {
  await pagina.getByRole('textbox').fill(texto);
  await pagina.getByRole('button', { name: 'Send' }).click();
};

const ds1 = (e: any) => e.resultados.find((r: any) => r.programa === 'DS1')?.estado;

await pagina.goto(`${base}/hablar`);
await enviar('There are two of us, I am 34 and we have 12 UF saved.');
await pagina.getByText('Done, I checked').waitFor();
const idOriginal = sessionId;

// La familia marca un papel como listo y guarda su folio, tal como lo haría en la app.
await pagina.goto(`${base}/documentos`);
await pagina.getByRole('button', { name: /DS\d+ —/ }).first().click();
await pagina.getByRole('checkbox').first().click();
await pagina.goto(`${base}/avisos`);
await pagina.getByRole('radio', { name: /Applied/ }).check();
await pagina.getByLabel("What's your file number?").fill('MI-123');
await pagina.getByRole('button', { name: 'Save file number' }).click();
const inicial = await estado();
console.log('1. ANTES DE LA FALLA  ', resumen(inicial));
if (inicial.resultados.length !== 4 || Object.values(inicial.documentosListos).filter(Boolean).length !== 1 || inicial.seguimiento.folio !== 'MI-123')
  throw new Error('el punto de partida no es el esperado: no se puede medir');

await pagina.goto(`${base}/resultado`);
await pagina.waitForTimeout(500);
await foto('00-estado-inicial');
await pagina.goto(`${base}/hablar`);
const respuesta2 = pagina.waitForResponse('**/api/chat');
await enviar('I made a mistake, we actually have 120 UF saved.');
await respuesta2;
await pagina.waitForTimeout(500);
await foto('0-chat-tras-falla-parcial');
const trasParcial = await estado();
console.log('2. TRAS FALLA PARCIAL ', resumen(trasParcial));
await pagina.goto(`${base}/resultado`);
await pagina.waitForTimeout(500);
await foto('1-tras-falla-parcial');

await pagina.goto(`${base}/hablar`);
await enviar('Are you still there?');
await pagina.getByRole('button', { name: 'Try demo mode' }).waitFor();
const antesDemo = await estado();
const guardadoServidor = (await repositorio.obtener(idOriginal)).perfil.ahorroUF;
console.log('3. TRAS FALLA TOTAL   ', resumen(antesDemo));
console.log('   respuestas del servidor', respuestas.map((r) => r.status).join(' '), '| ahorro en el servidor:', guardadoServidor);

await pagina.getByRole('button', { name: 'Try demo mode' }).click();
await pagina.getByText("You're in demo mode").waitFor();
await foto('2-demo');
await pagina.getByRole('button', { name: /Back to my conversation|Start my conversation/ }).click();
await pagina.waitForTimeout(500);
await foto('3-tras-salir');
const despues = await estado();
console.log('4. TRAS SALIR DEL DEMO', resumen(despues));
await pagina.goto(`${base}/resultado`);
await pagina.waitForTimeout(500);
await foto('4-resultado-tras-salir');

const intactos = (['perfil', 'resultados', 'documentosListos'] as const)
  .filter((c) => JSON.stringify(despues[c]) === JSON.stringify(antesDemo[c])).length
  + (despues.seguimiento.folio === antesDemo.seguimiento.folio ? 1 : 0);
const conservado = guardadoServidor === 120 && antesDemo.perfil.ahorroUF === 120;
console.log(`MEDIDA dato del turno fallido conservado: ${conservado ? 1 : 0} de 1`);
console.log(`MEDIDA datos intactos tras el demo: ${intactos} de 4`);
console.log(`MEDIDA DS1: ${ds1(inicial)} -> ${ds1(trasParcial)}`);
await navegador.close();
