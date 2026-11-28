/**
 * La falla a mitad de turno con servicios reales, antes y después del arreglo.
 * Real: el handler, el motor de reglas, el modelo en Amazon Bedrock y una tabla de DynamoDB.
 * Provocado: tras la llamada en que el modelo anota la corrección, la siguiente llamada se envía a un
 * modelo que no existe, así que el error lo devuelve Bedrock. Usar una tabla temporal, nunca la de producción.
 *
 * Uso: AWS_REGION=us-east-1 node --import <repo>/node_modules/tsx/dist/loader.mjs real-aws.mts <repo> <tabla> <repeticiones>
 */
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';

const [copia, tabla, repeticiones = '3'] = process.argv.slice(2);
if (!tabla?.includes('evidence')) throw new Error('La tabla debe ser la temporal (su nombre incluye "evidence")');

const requerir = createRequire(`${copia}/backend/package.json`);
const { BedrockRuntimeClient, ConverseCommand } = requerir('@aws-sdk/client-bedrock-runtime');
const { DynamoDBClient } = requerir('@aws-sdk/client-dynamodb');
const { DynamoDBDocumentClient, GetCommand } = requerir('@aws-sdk/lib-dynamodb');
const { crearHandler } = await import(`${copia}/backend/src/handler.ts`);
const { RepositorioDynamo } = await import(`${copia}/backend/src/chat/sesion-repositorio.ts`);
const { SIN_LIMITE } = await import(`${copia}/backend/src/chat/limite-global.ts`);
const { evaluarTodosLosProgramas } = await import(`${copia}/backend/src/rules-engine/index.ts`);

const MODELO = 'us.anthropic.claude-haiku-4-5-20251001-v1:0';
const MODELO_INEXISTENTE = 'us.anthropic.claude-does-not-exist-v1:0';

// La misma configuración de clientes que usa la función en producción.
const bedrock = new BedrockRuntimeClient({ requestHandler: { requestTimeout: 20_000 }, maxAttempts: 2 });
const dynamo = DynamoDBDocumentClient.from(new DynamoDBClient({}), { marshallOptions: { removeUndefinedValues: true } });

type Falla = 'ninguna' | 'primera-llamada' | 'tras-anotar';
let falla: Falla = 'ninguna';
let anotado = false;
let llamadas = 0;
let errorDeBedrock = '';

const invocar = async (input: any, opciones: any) => {
  const romper = falla === 'primera-llamada' || (falla === 'tras-anotar' && anotado);
  llamadas++;
  try {
    const salida = await bedrock.send(new ConverseCommand(romper ? { ...input, modelId: MODELO_INEXISTENTE } : input), opciones);
    if (salida.output?.message?.content?.some((b: any) => b.toolUse?.name === 'actualizar_perfil')) anotado = true;
    return salida;
  } catch (error: any) {
    errorDeBedrock = `${error.name}: ${error.message}`;
    throw error;
  }
};

const handler = crearHandler(
  () => ({ repositorio: new RepositorioDynamo(dynamo, tabla), modelId: MODELO, limite: SIN_LIMITE, invocar }),
  () => async () => new Uint8Array(),
  () => SIN_LIMITE,
);

// Pausa entre turnos: la cuota de peticiones de la cuenta es baja y sin ella responde ThrottlingException.
const PAUSA_MS = Number(process.env.PAUSA_MS ?? 25_000);

async function turno(sessionId: string, mensaje: string, conFalla: Falla) {
  await new Promise((r) => setTimeout(r, PAUSA_MS));
  falla = conFalla; anotado = false; llamadas = 0; errorDeBedrock = '';
  const r = await handler({
    rawPath: '/api/chat', isBase64Encoded: false, requestContext: { http: { method: 'POST' } },
    body: JSON.stringify({ sessionId, mensaje, idioma: 'en' }),
  });
  // Lo que quedó en la tabla, leído aparte y con lectura consistente.
  const { Item } = await dynamo.send(new GetCommand({ TableName: tabla, Key: { sessionId }, ConsistentRead: true }));
  const elegibles = Item ? evaluarTodosLosProgramas(Item.perfil, 'en').filter((p: any) => p.estado === 'elegible').map((p: any) => p.programa) : [];
  return { estado: r.statusCode, llamadas, errorDeBedrock, ahorroUF: Item?.perfil?.ahorroUF, mensajes: Item?.mensajes, elegibles };
}

const FAMILIA =
  'I am 34, I live in the Metropolitan Region, not in a special zone. We are two people: me and my 8 year old child, ' +
  'with no certified disability. My RSH bracket is 40 percent. I do not own a home and never received a housing subsidy. ' +
  'I am not applying individually under the DS49 exception. We have 12 UF saved in a savings account opened 20 months ago. ' +
  'Our monthly family income is 18 UF. We want to buy our first home.';
const CORRECCION = 'I made a mistake, we actually have 120 UF saved.';

const corridas = [];
for (let i = 1; i <= Number(repeticiones); i++) {
  const sessionId = randomUUID();
  const inicial = await turno(sessionId, FAMILIA, 'ninguna');
  const parcial = await turno(sessionId, CORRECCION, 'tras-anotar');
  const control = await turno(sessionId, 'Are you still there? We now have 200 UF saved.', 'primera-llamada');
  corridas.push({ corrida: i, inicial, parcial, control });
  console.log(`corrida ${i}`);
  for (const [nombre, t] of Object.entries({ inicial, parcial, control }))
    console.log(`  ${nombre.padEnd(8)} http=${t.estado} llamadas=${t.llamadas} ahorroUF=${t.ahorroUF} mensajes=${t.mensajes} califica=${t.elegibles.join(',')}${t.errorDeBedrock ? `\n           ${t.errorDeBedrock}` : ''}`);
}

const validas = corridas.filter((c) => c.inicial.estado === 200 && c.inicial.ahorroUF === 12 && c.parcial.errorDeBedrock);
console.log(`MEDIDA corridas válidas: ${validas.length} de ${corridas.length}`);
console.log(`MEDIDA corrección guardada en DynamoDB: ${validas.filter((c) => c.parcial.ahorroUF === 120).length} de ${validas.length}`);
console.log(`MEDIDA respuesta 200 con resultados: ${validas.filter((c) => c.parcial.estado === 200).length} de ${validas.length}`);
console.log(`MEDIDA control (falla en la primera llamada) sin cambios y 503: ${validas.filter((c) => c.control.estado === 503 && c.control.ahorroUF === c.parcial.ahorroUF && c.control.mensajes === c.parcial.mensajes).length} de ${validas.length}`);
console.log('JSON', JSON.stringify({ modelo: MODELO, fecha: new Date().toISOString(), corridas }));
