/* Motor común: consulta de referencia (software) y consulta escrita por el LLM local (Ollama).
   Todo corre en esta máquina: PostgreSQL local y Ollama en 127.0.0.1. Ningún dato sale del equipo. */
const path = require('node:path');
const { Client } = require('pg');
const { databaseConfig } = require(path.resolve(__dirname, '../../backend/db-config'));
const { NECESIDADES } = require('./necesidades');

const OLLAMA_URL = process.env.OLLAMA_URL || 'http://127.0.0.1:11434';
const MODELO = process.env.OLLAMA_MODEL || 'qwen2.5-coder:7b';
const OPCIONES = { temperature: 0, seed: 42, num_ctx: 8192 };
const INTENTOS = 3;
// Con temperatura 0 un reintento repetiría la misma consulta; cada reintento explora un poco más.
const TEMPERATURAS = [0, 0.4, 0.8];
const ROL_LECTURA = 'rtt_asistente_lectura';

if (!['127.0.0.1', 'localhost', '[::1]'].includes(new URL(OLLAMA_URL).hostname))
  throw new Error('OLLAMA_URL debe apuntar a esta misma máquina.');

/** Vistas que se le describen al modelo. Incluye vistas que no necesita, para que tenga que elegir. */
const VISTAS_MODELO = [
  'ventas', 'ventas_detalle', 'cartera', 'productos', 'pagos',
  'clientes', 'compras', 'caja_turnos', 'movimientos_inventario', 'cotizaciones',
];

const NOTAS_NEGOCIO = `Reglas del negocio ya resueltas por las vistas:
- ventas: una fila por factura de ingreso vigente. ingreso_neto es sin IVA y ya descuenta devoluciones; utilidad_bruta = ingreso_neto - costo. anio y mes son de la fecha de la factura.
- ventas_detalle: una fila por producto de cada factura, con unidades, ingreso_neto y utilidad_bruta netos.
- cartera: una fila por factura con saldo_pendiente > 0. dias_mora > 0 significa que ya venció.
- productos: existencia física, disponible (existencia menos reservas) y valor_inventario (existencia x costo medio) del almacén principal.
- pagos: un pago de cliente por fila, con forma_pago, monto, anio y mes.`;

function conectar() {
  return new Client(databaseConfig());
}

/** Ejecuta un SELECT en una transacción de sólo lectura, con el rol restringido del asistente. */
async function ejecutarLectura(cliente, sql) {
  await cliente.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
  try {
    await cliente.query(`SET LOCAL ROLE ${ROL_LECTURA}`);
    await cliente.query(`SET LOCAL statement_timeout = '10s'`);
    const r = await cliente.query(sql);
    const numericas = new Set(r.fields.filter((f) => TIPOS_NUMERICOS.has(f.dataTypeID)).map((f) => f.name));
    return { columnas: r.fields.map((f) => f.name), filas: r.rows.map((f) => normalizarFila(f, numericas)) };
  } finally {
    await cliente.query('ROLLBACK');
  }
}

/** int8 (20) y numeric (1700) llegan como texto desde pg; sólo esas columnas se convierten a número. */
const TIPOS_NUMERICOS = new Set([20, 1700]);
function normalizarFila(fila, numericas) {
  const salida = {};
  for (const [k, v] of Object.entries(fila)) {
    if (numericas.has(k) && v !== null) salida[k] = Number(v);
    else if (v instanceof Date) salida[k] = v.toISOString().slice(0, 10);
    else salida[k] = v;
  }
  return salida;
}

function encabezado(n) {
  return {
    necesidad: n.id,
    titulo: n.titulo,
    rol: n.rol,
    peticion: n.peticion,
    necesidad_de_negocio: n.necesidad,
    generado_en: new Date().toISOString(),
    base_de_datos: 'PostgreSQL local del ERP de Refacciones y Tractorepuestos Tampico (datos de prueba)',
  };
}

/** Parte 3: el software contesta con su consulta fija y comprobada. */
async function responderConSoftware(cliente, n) {
  const inicio = Date.now();
  const r = await ejecutarLectura(cliente, n.sql);
  return {
    ...encabezado(n),
    metodo: 'software (consulta SQL fija)',
    sql: n.sql,
    columnas: r.columnas,
    columnas_clave: n.columnas_clave,
    ordenado: Boolean(n.ordenado),
    filas: r.filas,
    total_filas: r.filas.length,
    duracion_ms: Date.now() - inicio,
  };
}

async function describirVistas(cliente) {
  const r = await cliente.query(
    `SELECT table_name, string_agg(column_name || ' ' || data_type, ', ' ORDER BY ordinal_position) AS cols
       FROM information_schema.columns
      WHERE table_schema = 'asistente_datos' AND table_name = ANY($1)
      GROUP BY table_name ORDER BY table_name`,
    [VISTAS_MODELO],
  );
  return r.rows.map((x) => `asistente_datos.${x.table_name}(${x.cols})`).join('\n');
}

function instrucciones(esquema) {
  return `Eres un analista de datos de una refaccionaria. Escribes consultas PostgreSQL de sólo lectura.
Tablas disponibles (sólo estas, siempre con el prefijo asistente_datos.):
${esquema}

${NOTAS_NEGOCIO}

Reglas:
- Una sola sentencia SELECT (puede empezar con WITH). Nada de INSERT, UPDATE, DELETE ni DDL.
- Usa nombres de columna claros en español con AS.
- No inventes columnas ni tablas. Usa una sola tabla si ya tiene todos los datos; no unas tablas sin necesidad.
- Para filtrar o agrupar por año o mes usa las columnas anio y mes que ya existen, no EXTRACT.
- Devuelve una columna por cada dato que pide la petición, sin omitir ninguno.
- "Los N con mayor X": incluye X, ORDER BY X DESC NULLS LAST y LIMIT N. Sin N, devuelve todas las filas.
- En cartera, la factura "más antigua" de un cliente es la de más días de mora: MAX(dias_mora).

Ejemplo (otra pregunta):
Petición: Dame los 3 clientes con mayor límite de crédito, con sus días de crédito.
{"sql": "SELECT cliente, dias_credito, limite_credito FROM asistente_datos.clientes ORDER BY limite_credito DESC NULLS LAST LIMIT 3", "explicacion": "Toma los tres clientes con el límite de crédito más alto."}
Responde sólo con JSON: {"sql": "<consulta>", "explicacion": "<qué hace la consulta, en una o dos frases, sin cifras>"}`;
}

async function llamarOllama(mensajes, temperatura = 0) {
  const res = await fetch(`${OLLAMA_URL}/api/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: MODELO, messages: mensajes, stream: false, format: 'json', options: { ...OPCIONES, temperature: temperatura, seed: OPCIONES.seed + Math.round(temperatura * 10) } }),
    signal: AbortSignal.timeout(240000),
  });
  if (!res.ok) throw new Error(`Ollama respondió ${res.status}`);
  const cuerpo = await res.json();
  return {
    contenido: cuerpo.message?.content ?? '',
    metricas: {
      tokens_entrada: cuerpo.prompt_eval_count,
      tokens_salida: cuerpo.eval_count,
      duracion_ms: Math.round((cuerpo.total_duration ?? 0) / 1e6),
    },
  };
}

/** Revisión mínima antes de ejecutar lo que escribió el modelo (además, el rol sólo puede leer). */
function revisarSql(sql) {
  const limpio = String(sql || '').trim().replace(/;\s*$/, '');
  if (!/^(select|with)\b/i.test(limpio)) return { error: 'La consulta debe empezar con SELECT o WITH.' };
  if (limpio.includes(';')) return { error: 'Sólo se permite una sentencia.' };
  if (/\b(insert|update|delete|drop|alter|create|grant|truncate|copy|pg_\w+)\b/i.test(limpio))
    return { error: 'La consulta contiene una palabra no permitida.' };
  return { sql: limpio };
}

/** Parte 4: el LLM local recibe la petición y escribe la consulta; el sistema la ejecuta. */
async function responderConLlm(cliente, n, esquema) {
  const mensajes = [
    { role: 'system', content: instrucciones(esquema) },
    { role: 'user', content: n.peticion },
  ];
  const intentos = [];
  for (let i = 1; i <= INTENTOS; i++) {
    const { contenido, metricas } = await llamarOllama(mensajes, TEMPERATURAS[i - 1]);
    const intento = { intento: i, temperatura: TEMPERATURAS[i - 1], salida_modelo: contenido, metricas };
    intentos.push(intento);
    let propuesta;
    try {
      propuesta = JSON.parse(contenido);
    } catch {
      intento.error = 'El modelo no devolvió JSON válido.';
    }
    const revision = propuesta ? revisarSql(propuesta.sql) : { error: intento.error };
    if (revision.sql) {
      try {
        const r = await ejecutarLectura(cliente, revision.sql);
        return {
          ...encabezado(n),
          metodo: `LLM local (Ollama ${MODELO}) escribe la consulta; el sistema la ejecuta`,
          modelo: MODELO,
          opciones_modelo: OPCIONES,
          sql: revision.sql,
          explicacion_modelo: propuesta.explicacion ?? null,
          columnas: r.columnas,
          filas: r.filas,
          total_filas: r.filas.length,
          intentos,
        };
      } catch (e) {
        intento.error = `PostgreSQL: ${e.message}`;
      }
    } else {
      intento.error = revision.error;
    }
    mensajes.push(
      { role: 'assistant', content: contenido },
      { role: 'user', content: correccion(intento.error, propuesta?.sql, esquema) },
    );
  }
  return {
    ...encabezado(n),
    metodo: `LLM local (Ollama ${MODELO})`,
    modelo: MODELO,
    resultado: 'sin_respuesta',
    mensaje: `El modelo no logró una consulta válida en ${INTENTOS} intentos; no se inventa respuesta.`,
    intentos,
  };
}

/** Compara el resultado del LLM con el del software: mismas filas y mismas columnas de la referencia. */
function comparar(referencia, llm) {
  if (!llm.filas) return { coincide: false, motivo: 'El LLM no produjo resultado.' };
  if (llm.filas.length !== referencia.filas.length)
    return { coincide: false, motivo: `Filas: software ${referencia.filas.length}, LLM ${llm.filas.length}.` };
  const huella = (filas, col) =>
    filas.map((f) => (typeof f[col] === 'number' ? f[col].toFixed(2) : String(f[col] ?? ''))).sort().join('|');
  const faltantes = [];
  for (const col of referencia.columnas_clave ?? referencia.columnas) {
    const h = huella(referencia.filas, col);
    if (!llm.columnas.some((c) => huella(llm.filas, c) === h)) faltantes.push(col);
  }
  if (faltantes.length)
    return { coincide: false, motivo: `Falta o difiere en el LLM: ${faltantes.join(', ')}.` };
  // Si la petición pide un orden (ranking), también cuenta: se compara la secuencia de la primera columna clave.
  if (!referencia.ordenado)
    return { coincide: true, motivo: 'Mismas filas y mismos valores en todos los datos pedidos (la petición no pide orden).' };
  const [primera] = referencia.columnas_clave ?? referencia.columnas;
  const secuencia = (filas, col) => filas.map((f) => String(f[col] ?? '')).join('|');
  const ordenRef = secuencia(referencia.filas, primera);
  if (!llm.columnas.some((c) => secuencia(llm.filas, c) === ordenRef))
    return { coincide: false, motivo: `Mismos valores, pero en otro orden que la referencia (por ${primera}).` };
  return { coincide: true, motivo: 'Mismas filas, mismos valores y mismo orden en todos los datos pedidos.' };
}

module.exports = {
  NECESIDADES, MODELO, conectar, describirVistas, responderConSoftware, responderConLlm, comparar,
  ejecutarLectura, revisarSql, correccion, NOTAS_NEGOCIO, VISTAS_MODELO,
};

/** Mensaje de corrección: el error de PostgreSQL más las columnas reales de las tablas que usó el modelo. */
function correccion(error, sql, esquema) {
  const usadas = new Set([...String(sql || '').matchAll(/asistente_datos\.(\w+)/gi)].map((x) => x[1].toLowerCase()));
  const columnas = esquema
    .split('\n')
    .filter((linea) => usadas.has(linea.slice('asistente_datos.'.length, linea.indexOf('(')).toLowerCase()));
  return `Error: ${error}\n${columnas.length ? `Columnas reales de las tablas que usaste:\n${columnas.join('\n')}\n` : ''}Revisa cada columna contra esa lista, corrige la consulta y responde con el mismo JSON.`;
}
