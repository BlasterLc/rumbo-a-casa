/**
 * Prueba sobre la app publicada, sin cambiar nada desplegado.
 *  1) Recorrido normal en el navegador: corrección de ahorro y entrada/salida del demo.
 *  2) Falla a mitad de turno: se agota casi toda la cuota de peticiones por minuto del modelo con
 *     llamadas mínimas y se envía la corrección; Bedrock rechaza por sí mismo la llamada siguiente.
 *  3) Control: la cuota agotada desde la primera llamada.
 * Las sesiones son ficticias y se borran al terminar.
 *
 * Uso: node --import <repo>/node_modules/tsx/dist/loader.mjs prod-test.mts <repo> <url> <tabla> <salida>
 */
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const [copia, base, tabla, salida] = process.argv.slice(2);
const web = createRequire(`${copia}/web/package.json`);
const back = createRequire(`${copia}/backend/package.json`);
const { chromium } = web('playwright');
const { BedrockRuntimeClient, ConverseCommand } = back('@aws-sdk/client-bedrock-runtime');
const { DynamoDBClient } = back('@aws-sdk/client-dynamodb');
const { DynamoDBDocumentClient, GetCommand, DeleteCommand } = back('@aws-sdk/lib-dynamodb');

const MODELO = 'us.anthropic.claude-haiku-4-5-20251001-v1:0';
const CORTADA = 'My answer got cut off';
const bedrock = new BedrockRuntimeClient({ maxAttempts: 1 });
const dynamo = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const espera = (s: number) => new Promise((r) => setTimeout(r, s * 1000));
const ahora = () => new Date().toISOString();
const anotar = (...a: unknown[]) => console.log(ahora(), ...a);

const FAMILIA =
  'I am 34, I live in the Metropolitan Region, not in a special zone. We are two people: me and my 8 year old child, ' +
  'with no certified disability. My RSH bracket is 40 percent. I do not own a home and never received a housing subsidy. ' +
  'I am not applying individually under the DS49 exception. We have 12 UF saved in a savings account opened 20 months ago. ' +
  'Our monthly family income is 18 UF. We want to buy our first home.';
const CORRECCION = 'I made a mistake, we actually have 120 UF saved.';

const sesiones = new Set<string>();
const resultados: any = { url: base, modelo: MODELO, inicio: ahora(), recorrido: null, intentos: [] };
const navegador = await chromium.launch();

async function abrir() {
  const contexto = await navegador.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, locale: 'en-US' });
  await contexto.addInitScript(() => localStorage.setItem('rumbo-idioma', 'en'));
  const pagina = await contexto.newPage();
  return { contexto, pagina };
}
const local = (p: any) => p.evaluate(() => JSON.parse(localStorage.getItem('rumbo-sesion') ?? 'null'));
const enTabla = async (sessionId: string) => (await dynamo.send(new GetCommand({ TableName: tabla, Key: { sessionId }, ConsistentRead: true }))).Item;
const califica = (e: any) => (e?.resultados ?? []).filter((r: any) => r.estado === 'elegible').map((r: any) => r.programa);

async function enviar(p: any, texto: string) {
  await p.getByRole('textbox').fill(texto);
  const respuesta = p.waitForResponse('**/api/chat', { timeout: 45_000 });
  await p.getByRole('button', { name: 'Send' }).click();
  const r = await respuesta;
  const cuerpo = await r.json().catch(() => ({}));
  await p.waitForTimeout(800);
  return { estado: r.status(), cuerpo };
}

async function foto(p: any, nombre: string, abajo = false) {
  if (abajo) {
    await p.evaluate(() => { for (const el of [document.scrollingElement, ...document.querySelectorAll('*')]) if (el && el.scrollHeight > el.clientHeight) el.scrollTop = el.scrollHeight; });
    await p.waitForTimeout(500);
  }
  await p.screenshot({ path: `${salida}/${nombre}.png` });
}

/** Familia nueva con su primer turno respondido y 12 UF guardadas. */
async function familia() {
  const { contexto, pagina } = await abrir();
  await pagina.goto(`${base}/hablar`);
  const r = await enviar(pagina, FAMILIA);
  const id = (await local(pagina))?.sessionId;
  if (id) sesiones.add(id);
  const item = id ? await enTabla(id) : undefined;
  return { contexto, pagina, id, listo: r.estado === 200 && item?.perfil?.ahorroUF === 12, estado: r.estado };
}

/** La familia marca un papel como listo y guarda su folio, como lo haría en la app. */
async function avanzar(p: any) {
  await p.goto(`${base}/documentos`);
  await p.getByRole('button', { name: /DS\d+ —/ }).first().click();
  await p.getByRole('checkbox').first().click();
  await p.goto(`${base}/avisos`);
  await p.getByRole('radio', { name: /Applied/ }).check();
  await p.getByLabel("What's your file number?").fill('MI-123');
  await p.getByRole('button', { name: 'Save file number' }).click();
  await p.waitForTimeout(500);
  await p.goto(`${base}/hablar`);
}

/** Desde el aviso de error: entrar al demo, volver y comparar lo que guarda el navegador. */
async function probarDemo(p: any) {
  const antes = await local(p);
  await p.getByRole('button', { name: 'Try demo mode' }).click();
  await p.getByText("You're in demo mode").waitFor();
  await p.waitForTimeout(1500);
  await foto(p, '3-demo', true);
  await p.getByRole('button', { name: 'Back to my conversation' }).click();
  await p.waitForTimeout(800);
  await p.goto(`${base}/resultado`); await p.waitForTimeout(1000); await foto(p, '4-resultado-tras-demo');
  const despues = await local(p);
  const campos = ['sessionId', 'perfil', 'resultados', 'documentosListos', 'seguimiento'];
  return { intactos: campos.filter((k) => JSON.stringify(antes[k]) === JSON.stringify(despues[k])), de: campos.length,
    documentos: Object.values(despues.documentosListos).filter(Boolean).length, folio: despues.seguimiento.folio, califica: califica(despues) };
}

/** Gasta la cuota de peticiones hasta el primer rechazo. */
async function agotarCuota() {
  let aceptadas = 0;
  for (let i = 0; i < 40; i++) {
    try {
      await bedrock.send(new ConverseCommand({ modelId: MODELO, messages: [{ role: 'user', content: [{ text: 'ok' }] }], inferenceConfig: { maxTokens: 1 } }));
      aceptadas++;
    } catch (error: any) {
      if (error.name === 'ThrottlingException') return aceptadas;
      throw error;
    }
  }
  return aceptadas;
}

try {
  // 1) Recorrido normal
  const a = await familia();
  anotar('recorrido: primer turno', a.estado, a.listo);
  if (a.listo) {
    const p = a.pagina;
    await espera(30);
    const c = await enviar(p, CORRECCION);
    await foto(p, '1-chat-correccion', true);
    await p.goto(`${base}/resultado`); await p.waitForTimeout(1000); await foto(p, '2-resultado');
    resultados.recorrido = { correccionHttp: c.estado, ahorroEnTabla: (await enTabla(a.id!))?.perfil?.ahorroUF, califica: califica(await local(p)) };
    anotar('recorrido:', JSON.stringify(resultados.recorrido));
  }
  await a.contexto.close();

  // 2 y 3) Falla a mitad de turno por cuota y control
  const limite = Date.now() + 20 * 60_000;
  let pausa = 7;
  let capturas = 0;
  let controles = 0;
  while (Date.now() < limite && (capturas < 3 || controles < 1)) {
    await espera(75); // la cuota se recupera
    const f = await familia();
    if (!f.listo) { anotar('preparación fallida', f.estado); await f.contexto.close(); continue; }
    const esControl = controles < 1;
    if (esControl) await avanzar(f.pagina);
    await espera(65);
    const aceptadas = await agotarCuota();
    const w = esControl ? 0 : pausa;
    await espera(w);
    const enviado = ahora();
    const r = await enviar(f.pagina, CORRECCION);
    const item = await enTabla(f.id!);
    const respuesta: string = r.cuerpo?.respuesta ?? r.cuerpo?.mensaje ?? '';
    const tipo = r.estado === 200 && respuesta.startsWith(CORTADA) ? 'falla-a-mitad' : r.estado === 503 ? 'falla-primera-llamada' : r.estado === 200 ? 'sin-falla' : 'otro';
    const intento = { enviado, esControl, pausa: w, cuotaGastada: aceptadas, tipo, http: r.estado, ahorroEnTabla: item?.perfil?.ahorroUF, mensajes: item?.mensajes, califica: r.cuerpo?.resultados ? califica(r.cuerpo) : undefined, sessionId: f.id };
    resultados.intentos.push(intento);
    anotar('intento', JSON.stringify({ ...intento, sessionId: undefined }));
    if (tipo === 'falla-a-mitad') {
      capturas++;
      await foto(f.pagina, `5-falla-real-${capturas}-chat`, true);
      await f.pagina.goto(`${base}/resultado`); await f.pagina.waitForTimeout(1000); await foto(f.pagina, `5-falla-real-${capturas}-resultado`);
    } else if (tipo === 'falla-primera-llamada') {
      controles++;
      if (controles === 1) await foto(f.pagina, '6-control-chat', true);
      if (esControl) {
        resultados.demo = await probarDemo(f.pagina);
        anotar('demo:', JSON.stringify(resultados.demo));
      }
      if (!esControl) pausa = Math.min(pausa + 3, 20);
    } else if (tipo === 'sin-falla') pausa = Math.max(pausa - 2, 1);
    await f.contexto.close();
  }
} finally {
  await navegador.close();
  resultados.fin = ahora();
  let borradas = 0;
  for (const sessionId of sesiones) {
    await dynamo.send(new DeleteCommand({ TableName: tabla, Key: { sessionId } }));
    borradas++;
  }
  resultados.sesionesDePruebaBorradas = borradas;
  writeFileSync(`${salida}/resultados.json`, JSON.stringify(resultados, null, 2));
  anotar('fin; sesiones de prueba borradas:', borradas);
}
