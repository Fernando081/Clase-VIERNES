/* Proyecto final: 5 necesidades × 4 etapas (inicial, few-shot, RAG, harness) × 10 iteraciones.
   Cada iteración es una sesión nueva con Ollama. El modelo escribe la consulta SQL; el programa la
   ejecuta en modo sólo lectura y compara el resultado con la referencia (consulta fija verificada).
   Uso: node experimento.js            (MATRICULA por variable de entorno)
        node experimento.js N3          (sólo una necesidad) */
const fs = require('node:fs');
const path = require('node:path');
const m = require('../avance-llm/motor');

const OLLAMA_URL = 'http://127.0.0.1:11434';
const CONFIG = {
  modelo: m.MODELO,
  temperatura: 0.2,
  num_ctx: 4096,
  num_predict: 300,
  semilla_base: 100, // semilla = 100 + iteración: misma serie en todas las etapas
  iteraciones: 10,
  rag: { metodo: 'BM25 (k1=1.2, b=0.75) sobre fragmentos', fragmento: 'una vista por fragmento (columnas + regla de negocio + palabras clave)', recuperados: 3, embeddings: 'no aplica' },
  harness: { nombre: 'Harness propio en Node.js', herramientas: ['buscar_contexto (BM25)', 'ejecutar_sql (PostgreSQL sólo lectura)', 'describir_vista (columnas reales)'], intentos_max: 3 },
};
const MATRICULA = process.env.MATRICULA || 'MATRICULA';
const SALIDA = path.join(__dirname, 'resultados');

/* ---------- Prompts ---------- */
const BASE = `Eres un analista de datos de una refaccionaria. Escribes consultas PostgreSQL de sólo lectura.`;
const REGLAS = `Reglas:
- Una sola sentencia SELECT (puede empezar con WITH), con el prefijo asistente_datos. en cada tabla.
- Usa nombres de columna claros en español con AS.
Responde sólo con JSON: {"sql": "<consulta>", "explicacion": "<una frase>"}`;

const EJEMPLOS = [
  { p: 'Dame los 3 clientes con mayor límite de crédito, con sus días de crédito.',
    sql: 'SELECT cliente, dias_credito, limite_credito FROM asistente_datos.clientes ORDER BY limite_credito DESC NULLS LAST LIMIT 3' },
  { p: 'Dame, para 2026, cuántas compras y el total comprado a cada proveedor, del mayor al menor.',
    sql: 'SELECT proveedor, COUNT(*) AS compras, SUM(total) AS total_comprado FROM asistente_datos.compras WHERE anio = 2026 GROUP BY proveedor ORDER BY total_comprado DESC' },
  { p: 'Dame el número de cotizaciones y su importe sin IVA de cada mes de 2026.',
    sql: 'SELECT mes, COUNT(*) AS cotizaciones, SUM(importe_sin_iva) AS importe_sin_iva FROM asistente_datos.cotizaciones WHERE anio = 2026 GROUP BY mes ORDER BY mes' },
];
const textoEjemplos = () => 'Ejemplos resueltos (otras preguntas):\n' +
  EJEMPLOS.map((e) => `Petición: ${e.p}\n{"sql": "${e.sql}", "explicacion": "..."}`).join('\n');

/* ---------- RAG: fragmentos y BM25 ---------- */
const CLAVES = {
  ventas: 'facturas ventas ingreso neto utilidad bruta mes año vendedor total',
  ventas_detalle: 'productos vendidos unidades ingreso utilidad por producto partidas',
  cartera: 'saldo vencido mora vencimiento cobranza clientes facturas pendientes deuda',
  productos: 'existencia disponible inventario valor almacén costo precio producto',
  pagos: 'pagos cobros forma de pago monto recibidos clientes',
  clientes: 'clientes crédito límite rfc ciudad',
  compras: 'compras proveedores total comprado',
  caja_turnos: 'caja turnos apertura cierre diferencia efectivo',
  movimientos_inventario: 'kardex movimientos entradas salidas inventario',
  cotizaciones: 'cotizaciones importe facturada',
};
function fragmentos(esquema) {
  const notas = m.NOTAS_NEGOCIO.split('\n').filter((l) => l.startsWith('- '));
  return esquema.split('\n').map((linea) => {
    const vista = linea.slice('asistente_datos.'.length, linea.indexOf('('));
    const nota = notas.find((n) => n.startsWith(`- ${vista}:`)) ?? '';
    return { vista, texto: `${linea}\n${nota}\nTemas: ${CLAVES[vista] ?? ''}`.trim() };
  });
}
const tokens = (s) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').match(/[a-z0-9_]+/g) ?? [];
function bm25(consulta, docs, k = 3, k1 = 1.2, b = 0.75) {
  const tk = docs.map((d) => tokens(d.texto.replace(/_/g, ' ') + ' ' + d.texto));
  const prom = tk.reduce((a, t) => a + t.length, 0) / tk.length;
  const q = [...new Set(tokens(consulta))];
  const puntajes = tk.map((t, i) => {
    let s = 0;
    for (const w of q) {
      const f = t.filter((x) => x === w).length;
      if (!f) continue;
      const df = tk.filter((x) => x.includes(w)).length;
      const idf = Math.log(1 + (docs.length - df + 0.5) / (df + 0.5));
      s += idf * (f * (k1 + 1)) / (f + k1 * (1 - b + b * t.length / prom));
    }
    return { ...docs[i], puntaje: Number(s.toFixed(3)) };
  });
  return puntajes.sort((a, c) => c.puntaje - a.puntaje).slice(0, k);
}

function promptSistema(etapa, esquema, recuperados) {
  const datosCompletos = `Tablas disponibles:\n${esquema}\n\n${m.NOTAS_NEGOCIO}`;
  if (etapa === 'inicial') return `${BASE}\n${datosCompletos}\n\n${REGLAS}`;
  if (etapa === 'fewshot') return `${BASE}\n${datosCompletos}\n\n${textoEjemplos()}\n\n${REGLAS}`;
  const contexto = `Contexto recuperado (las tablas más relevantes para la petición):\n${recuperados.map((r) => r.texto).join('\n\n')}`;
  return `${BASE}\n${contexto}\n\n${textoEjemplos()}\n\n${REGLAS}`;
}

/* ---------- Ollama ---------- */
async function chat(mensajes, semilla) {
  const res = await fetch(`${OLLAMA_URL}/api/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: CONFIG.modelo, messages: mensajes, stream: false, format: 'json',
      options: { temperature: CONFIG.temperatura, seed: semilla, num_ctx: CONFIG.num_ctx, num_predict: CONFIG.num_predict } }),
    signal: AbortSignal.timeout(300000),
  });
  if (!res.ok) throw new Error(`Ollama ${res.status}`);
  const c = await res.json();
  return { contenido: c.message?.content ?? '', ms: Math.round((c.total_duration ?? 0) / 1e6) };
}

async function intentar(cliente, contenido) {
  let propuesta;
  try { propuesta = JSON.parse(contenido); } catch { return { error: 'JSON inválido' }; }
  const rev = m.revisarSql(propuesta.sql);
  if (rev.error) return { error: rev.error, sql: propuesta.sql };
  try {
    const r = await m.ejecutarLectura(cliente, rev.sql);
    return { sql: rev.sql, columnas: r.columnas, filas: r.filas };
  } catch (e) { return { error: `PostgreSQL: ${e.message}`, sql: rev.sql }; }
}

async function iteracion(cliente, n, etapa, it, esquema, frags) {
  const semilla = CONFIG.semilla_base + it;
  const traza = { necesidad: n.id, etapa, iteracion: it, semilla, pasos: [] };
  let recuperados = [];
  if (etapa === 'rag' || etapa === 'harness') {
    recuperados = bm25(n.peticion, frags, CONFIG.rag.recuperados);
    traza.pasos.push({ herramienta: 'buscar_contexto', recuperados: recuperados.map((r) => ({ vista: r.vista, puntaje: r.puntaje })) });
  }
  const mensajes = [{ role: 'system', content: promptSistema(etapa, esquema, recuperados) }, { role: 'user', content: n.peticion }];
  const max = etapa === 'harness' ? CONFIG.harness.intentos_max : 1;
  let r;
  for (let i = 1; i <= max; i++) {
    let salida;
    try { salida = await chat(mensajes, semilla + (i - 1) * 1000); }
    catch (e) { r = { error: e.message }; traza.pasos.push({ paso: 'modelo', error: e.message }); break; }
    r = await intentar(cliente, salida.contenido);
    traza.pasos.push({ paso: 'modelo', intento: i, ms: salida.ms, salida: salida.contenido });
    traza.pasos.push({ herramienta: 'ejecutar_sql', sql: r.sql ?? null, resultado: r.error ?? `${r.filas.length} filas` });
    if (!r.error || i === max) break;
    const msg = m.correccion(r.error, r.sql, esquema);
    traza.pasos.push({ herramienta: 'describir_vista', devuelve: msg });
    mensajes.push({ role: 'assistant', content: salida.contenido }, { role: 'user', content: msg });
  }
  return { r, traza };
}

/* ---------- CSV ---------- */
const COLS = ['matricula', 'necesidad_id', 'etapa', 'iteracion', 'prompt', 'respuesta_esperada', 'respuesta_obtenida', 'acierto', 'cambio_aplicado'];
const celda = (v) => `"${String(v ?? '').replace(/"/g, '""').replace(/\r?\n/g, ' ')}"`;
function resumen(columnas, filas, claves) {
  const cols = claves ?? columnas;
  const recorte = filas.map((f) => Object.fromEntries(cols.map((c) => [c, f[c]])));
  const txt = JSON.stringify(recorte);
  return txt.length <= 1500 ? txt : `${filas.length} filas; primeras 5: ${JSON.stringify(recorte.slice(0, 5))}`;
}
const CAMBIOS = {
  inicial: 'sin cambios (línea base: prompt + esquema completo)',
  fewshot: 'se agregan 3 ejemplos resueltos de otras preguntas',
  rag: 'el esquema completo se sustituye por 3 fragmentos recuperados con BM25',
  harness: 'RAG dentro del harness: ejecuta el SQL y, si falla, devuelve el error y las columnas reales (hasta 3 intentos)',
};

module.exports = { CONFIG, EJEMPLOS, promptSistema, fragmentos, bm25, CAMBIOS };
if (require.main === module) (async () => {
  fs.mkdirSync(path.join(SALIDA, 'trazas'), { recursive: true });
  const cliente = m.conectar();
  await cliente.connect();
  const esquema = await m.describirVistas(cliente);
  const frags = fragmentos(esquema);
  fs.writeFileSync(path.join(SALIDA, 'configuracion.json'), JSON.stringify({ ...CONFIG, ejemplos_fewshot: EJEMPLOS }, null, 2));
  fs.writeFileSync(path.join(SALIDA, 'fragmentos_rag.json'), JSON.stringify(frags, null, 2));
  const etapas = ['inicial', 'fewshot', 'rag', 'harness'];
  const solo = process.argv[2];
  const NECS = m.NECESIDADES.filter((n) => !solo || n.id === solo);
  for (const n of NECS) {
    const ref = await m.responderConSoftware(cliente, n);
    const esperada = resumen(ref.columnas, ref.filas, ref.columnas_clave);
    const archivo = path.join(SALIDA, `necesidad_${n.id.slice(1)}.csv`);
    fs.writeFileSync(archivo, '﻿' + COLS.join(',') + '\n');
    for (const etapa of etapas) {
      for (let it = 1; it <= CONFIG.iteraciones; it++) {
        const t0 = Date.now();
        const { r, traza } = await iteracion(cliente, n, etapa, it, esquema, frags);
        const cmp = r.filas ? m.comparar(ref, { columnas: r.columnas, filas: r.filas }) : { coincide: false, motivo: r.error };
        const obtenida = r.filas ? resumen(r.columnas, r.filas) : `ERROR: ${r.error}`;
        traza.comparacion = cmp;
        fs.writeFileSync(path.join(SALIDA, 'trazas', `${n.id}-${etapa}-${String(it).padStart(2, '0')}.json`), JSON.stringify(traza, null, 2));
        const fila = [MATRICULA, n.id, etapa, it, n.peticion, esperada, obtenida, cmp.coincide ? 1 : 0,
          it === 1 ? CAMBIOS[etapa] : `sin cambios (sesión nueva, semilla ${CONFIG.semilla_base + it})`];
        fs.appendFileSync(archivo, fila.map(celda).join(',') + '\n');
        console.log(`${new Date().toLocaleTimeString()} ${n.id} ${etapa} ${it} → ${cmp.coincide ? 1 : 0} (${((Date.now() - t0) / 1000).toFixed(1)} s) ${cmp.coincide ? '' : cmp.motivo}`);
      }
    }
  }
  await cliente.end();
})().catch((e) => { console.error(e); process.exit(1); });
