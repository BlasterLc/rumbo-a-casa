import type {
  ContentBlock,
  ConverseCommandInput,
  ConverseCommandOutput,
  Message,
} from '@aws-sdk/client-bedrock-runtime';
import { IDIOMA_POR_DEFECTO, type Idioma, type Perfil } from '../rules-engine/index';
import { HERRAMIENTAS, ejecutarHerramienta } from './herramientas';
import { MENSAJES_CHAT } from './mensajes';
import { construirSystemPrompt } from './prompt';

export type InvocarConverse = (
  input: ConverseCommandInput,
  opciones?: { abortSignal?: AbortSignal },
) => Promise<ConverseCommandOutput>;

export const MAX_VUELTAS_HERRAMIENTAS = 6;
const REINTENTOS_RESPUESTA_VACIA = 1;

// El texto que el modelo escribe junto a una herramienta se escribe antes de conocer su resultado.
// Si habla de calificar o de elegibilidad, es un veredicto que el motor todavía no comprobó.
const HABLA_DE_VEREDICTO = /calific|elegib|qualif|eligib/i;

// Se mantiene exportada por compatibilidad: es la respuesta de respaldo en español.
export const RESPUESTA_RESPALDO = MENSAJES_CHAT.es.respaldo;

// Se mantiene exportado por compatibilidad: es el prompt en español.
export const SYSTEM_PROMPT = construirSystemPrompt('es');

export interface EntradaConversar {
  perfil: Perfil;
  historial: Message[];
  mensaje: string;
  idioma?: Idioma;
}

export interface SalidaConversar {
  perfil: Perfil;
  historial: Message[];
  respuesta: string;
  /** Solo en una salida parcial: el error del modelo que cortó el turno después de cambiar el perfil. */
  fallo?: unknown;
}

const textoDe = (contenido: ContentBlock[]) =>
  contenido
    .map((bloque) => bloque.text ?? '')
    .join('')
    .trim();

export async function conversar(
  invocar: InvocarConverse,
  modelId: string,
  entrada: EntradaConversar,
): Promise<SalidaConversar> {
  let perfil = entrada.perfil;
  const idioma = entrada.idioma ?? IDIOMA_POR_DEFECTO;
  const respaldo = MENSAJES_CHAT[idioma].respaldo;
  const inicio: Message[] = [...entrada.historial, { role: 'user', content: [{ text: entrada.mensaje }] }];
  const enCurso: Message[] = [...inicio];
  let reintentosVacios = 0;
  const textosPrevios: string[] = [];

  for (let vuelta = 0; vuelta < MAX_VUELTAS_HERRAMIENTAS; vuelta++) {
    let salida: ConverseCommandOutput;
    try {
      salida = await invocar({
        modelId,
        system: [{ text: construirSystemPrompt(idioma) }],
        messages: [...enCurso],
        toolConfig: { tools: HERRAMIENTAS },
        inferenceConfig: { maxTokens: 1024, temperature: 0.3 },
      });
    } catch (error) {
      // Sin datos nuevos no hay nada que rescatar: el error sigue su curso (503).
      if (JSON.stringify(perfil) === JSON.stringify(entrada.perfil)) throw error;
      // `enCurso` termina siempre en un turno `user`, así que cerrar con el aviso mantiene los roles alternados.
      const respuesta = MENSAJES_CHAT[idioma].respuestaCortada;
      return {
        perfil,
        historial: [...enCurso, { role: 'assistant', content: [{ text: respuesta }] }],
        respuesta,
        fallo: error,
      };
    }
    const contenido = salida.output?.message?.content ?? [];
    const pedidos = contenido.filter((bloque) => bloque.toolUse);

    if (salida.stopReason !== 'tool_use' || pedidos.length === 0) {
      // A veces el modelo escribe su respuesta, llama a una herramienta y luego cierra el turno sin
      // texto (`end_turn` con contenido vacío): lo que ya escribió antes de la herramienta es su
      // respuesta, así que se usa. Reintentar con los mismos mensajes no sirve, sale vacío igual.
      const previo = textosPrevios.join('\n\n');
      // Solo se aprovecha el texto previo si no afirma un veredicto: eso lo decide el motor, no el modelo.
      const texto = textoDe(contenido) || (HABLA_DE_VEREDICTO.test(previo) ? '' : previo);
      if (!texto && reintentosVacios < REINTENTOS_RESPUESTA_VACIA) {
        reintentosVacios++;
        // Reintentar con los mismos mensajes sale vacío igual: se le recuerda que conteste con los resultados.
        const ultimo = enCurso.at(-1);
        if (ultimo?.role === 'user' && ultimo.content?.some((bloque) => bloque.toolResult)) {
          enCurso[enCurso.length - 1] = {
            ...ultimo,
            content: [...(ultimo.content ?? []), { text: MENSAJES_CHAT[idioma].recordatorioResponder }],
          };
        }
        continue;
      }
      const respuesta = texto || respaldo;
      return {
        perfil,
        historial: [...enCurso, { role: 'assistant', content: [{ text: respuesta }] }],
        respuesta,
      };
    }

    const textoPrevio = textoDe(contenido);
    if (textoPrevio) textosPrevios.push(textoPrevio);
    // El bloque de la herramienta se conserva; el texto que afirma un veredicto no comprobado se quita
    // del turno para que no quede en el historial ni ancle al modelo en los turnos siguientes.
    enCurso.push({
      role: 'assistant',
      content: contenido.filter((bloque) => !(bloque.text && HABLA_DE_VEREDICTO.test(bloque.text))),
    });
    const resultados = pedidos.map(({ toolUse }): ContentBlock => {
      const r = ejecutarHerramienta(toolUse?.name ?? '', toolUse?.input, perfil, idioma);
      perfil = r.perfil;
      return {
        toolResult: {
          toolUseId: toolUse?.toolUseId,
          // Paso por JSON: el SDK exige JSON plano y así se descartan los undefined.
          content: [{ json: JSON.parse(JSON.stringify(r.salida)) }],
          status: r.error ? 'error' : 'success',
        },
      };
    });
    enCurso.push({ role: 'user', content: resultados });
  }

  return {
    perfil,
    historial: [...inicio, { role: 'assistant', content: [{ text: respaldo }] }],
    respuesta: respaldo,
  };
}
