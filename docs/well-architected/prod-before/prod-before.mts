/**
 * La misma falla a mitad de turno de prod-test.mts, con la versión anterior desplegada.
 * La versión anterior responde 503 falle la llamada que falle, así que cada intento anota las horas
 * para contar después, en las métricas de Bedrock, cuántas llamadas del turno tuvieron éxito.
 * Las sesiones son ficticias y se borran al terminar.
 *
 * Uso: node --import <repo>/node_modules/tsx/dist/loader.mjs prod-before.mts <repo> <url> <tabla> <salida> <intentos>
 */
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const [copia, base, tabla, salida, cuantos = '4'] = process.argv.slice(2);
const web = createRequire(`${copia}/web/package.json`);
const back = createRequire(`${copia}/backend/package.json`);
const { chromium } = web('playwright');
const { BedrockRuntimeClient, ConverseCommand } = back('@aws-sdk/client-bedrock-runtime');
const { DynamoDBClient } = back('@aws-sdk/client-dynamodb');
const { DynamoDBDocumentClient, GetCommand, DeleteCommand } = back('@aws-sdk/lib-dynamodb');

const MODELO = 'us.anthropic.claude-haiku-4-5-20251001-v1:0';
const bedrock = new BedrockRuntimeClient({ maxAttempts: 1, requestHandler: { requestTimeout: 20_000 } });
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
const resultados: any = { url: base, modelo: MODELO, inicio: ahora(), intentos: [] };
const guardar = () => writeFileSync(`${salida}/resultados.json`, JSON.stringify(resultados, null, 2));
const navegador = await chromium.launch();

async function enviar(p: any, texto: string) {
  await p.getByRole('textbox').fill(texto);
  const respuesta = p.waitForResponse('**/api/chat', { timeout: 45_000 });
  await p.getByRole('button', { name: 'Send' }).click();
  const r = await respuesta;
  await p.waitForTimeout(800);
  return r.status();
}
async function foto(p: any, nombre: string) {
  await p.evaluate(() => { for (const el of [document.scrollingElement, ...document.querySelectorAll('*')]) if (el && el.scrollHeight > el.clientHeight) el.scrollTop = el.scrollHeight; });
  await p.waitForTimeout(500);
  await p.screenshot({ path: `${salida}/${nombre}.png` });
}
const enTabla = async (sessionId: string) => (await dynamo.send(new GetCommand({ TableName: tabla, Key: { sessionId }, ConsistentRead: true }))).Item;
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
  for (let n = 1; n <= Number(cuantos); n++) {
    let contexto: any;
    try {
      await espera(75);
      contexto = await navegador.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, locale: 'en-US' });
      await contexto.addInitScript(() => localStorage.setItem('rumbo-idioma', 'en'));
      const p = await contexto.newPage();
      await p.goto(`${base}/hablar`);
      const preparado = await enviar(p, FAMILIA);
      const id = (await p.evaluate(() => JSON.parse(localStorage.getItem('rumbo-sesion') ?? 'null')))?.sessionId;
      if (id) sesiones.add(id);
      const antes = id ? await enTabla(id) : undefined;
      if (preparado !== 200 || antes?.perfil?.ahorroUF !== 12) { anotar('intento', n, 'preparación fallida', preparado); continue; }
      // Más de dos minutos entre el primer turno y la medición, para que caigan en minutos distintos.
      await espera(135);
      const gasto = ahora();
      const cuotaGastada = await agotarCuota();
      await espera(7);
      const enviado = ahora();
      const http = await enviar(p, CORRECCION);
      const respondido = ahora();
      const item = await enTabla(id);
      const intento = { intento: n, gasto, enviado, respondido, cuotaGastada, http, ahorroEnTabla: item?.perfil?.ahorroUF, mensajes: item?.mensajes };
      resultados.intentos.push(intento);
      anotar('intento', JSON.stringify(intento));
      await foto(p, `antes-falla-${n}-chat`);
      await p.goto(`${base}/resultado`); await p.waitForTimeout(1000);
      await p.screenshot({ path: `${salida}/antes-falla-${n}-resultado.png` });
      guardar();
    } catch (error: any) {
      anotar('intento', n, 'error del guion', error.message?.slice(0, 200));
    } finally {
      await contexto?.close();
    }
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
  guardar();
  anotar('fin; sesiones de prueba borradas:', borradas);
}
