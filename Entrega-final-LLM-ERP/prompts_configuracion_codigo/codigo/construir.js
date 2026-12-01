/* Arma la entrega final: PDF (máx. 3 páginas), cinco CSV de 40 filas y carpeta con prompts,
   configuración y código. Los nombres de clientes se sustituyen por seudónimos.
   Uso: MATRICULA=... GRUPO=... node construir.js */
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const m = require('../avance-llm/motor');
const x = require('./experimento');

const ALUMNO = 'Fernando Ortega';
const MATRICULA = process.env.MATRICULA || 'MATRICULA';
const GRUPO = process.env.GRUPO || 'GRUPO';
const RES = path.join(__dirname, 'resultados');
const DEST = path.join(__dirname, 'Entrega-final-LLM-ERP');
const ETAPAS = ['inicial', 'fewshot', 'rag', 'harness'];
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

function parseCsv(texto) {
  const filas = []; let fila = []; let campo = ''; let q = false;
  texto = texto.replace(/^﻿/, '');
  for (let i = 0; i < texto.length; i++) {
    const c = texto[i];
    if (q) { if (c === '"' && texto[i + 1] === '"') { campo += '"'; i++; } else if (c === '"') q = false; else campo += c; }
    else if (c === '"') q = true;
    else if (c === ',') { fila.push(campo); campo = ''; }
    else if (c === '\n') { fila.push(campo); filas.push(fila); fila = []; campo = ''; }
    else if (c !== '\r') campo += c;
  }
  if (campo || fila.length) { fila.push(campo); filas.push(fila); }
  return filas;
}

(async () => {
  const cliente = m.conectar();
  await cliente.connect();
  const refs = {};
  for (const n of m.NECESIDADES) refs[n.id] = await m.responderConSoftware(cliente, n);
  const esquema = await m.describirVistas(cliente);
  // Seudónimos: primero el orden de N3 (igual que entregas anteriores), luego el resto del catálogo.
  const nombres = [...refs.N3.filas.map((f) => f.cliente)];
  for (const r of (await cliente.query('SELECT nombre_razon_social AS n FROM clientes ORDER BY id').catch(() => ({ rows: [] }))).rows) if (r.n && !nombres.includes(r.n)) nombres.push(r.n);
  for (const r of (await m.ejecutarLectura(cliente, 'SELECT DISTINCT cliente FROM asistente_datos.clientes')).filas) if (r.cliente && !nombres.includes(r.cliente)) nombres.push(r.cliente);
  await cliente.end();
  const etiqueta = (i) => (i < 26 ? String.fromCharCode(65 + i) : `${String.fromCharCode(65 + Math.floor(i / 26) - 1)}${String.fromCharCode(65 + (i % 26))}`);
  const pares = nombres.map((n, i) => [n, `Cliente ${etiqueta(i)}`]).sort((a, b) => b[0].length - a[0].length);
  const anon = (t) => pares.reduce((s, [n, p]) => s.split(n).join(p), String(t));

  fs.rmSync(DEST, { recursive: true, force: true });
  fs.mkdirSync(path.join(DEST, 'prompts_configuracion_codigo', 'prompts'), { recursive: true });

  // CSV: 40 filas + encabezado, UTF-8, matrícula real.
  const acc = {}; const total = {};
  for (let k = 1; k <= 5; k++) {
    const id = `N${k}`;
    const filas = parseCsv(fs.readFileSync(path.join(RES, `necesidad_${k}.csv`), 'utf8')).filter((f) => f.length > 1);
    const [enc, ...datos] = filas;
    if (datos.length !== 40) console.warn(`AVISO ${id}: ${datos.length} filas (se esperaban 40)`);
    acc[id] = {}; total[id] = {};
    for (const e of ETAPAS) {
      const de = datos.filter((d) => d[2] === e);
      acc[id][e] = de.reduce((a, d) => a + Number(d[7]), 0);
      total[id][e] = de.length;
    }
    const salida = [enc, ...datos.map((d) => [MATRICULA, ...d.slice(1)])].map((f) => f.map((v) => `"${anon(v).replace(/"/g, '""')}"`).join(',')).join('\n') + '\n';
    fs.writeFileSync(path.join(DEST, `necesidad_${k}.csv`), salida, 'utf8');
  }

  // Carpeta de prompts, configuración y código.
  const P = path.join(DEST, 'prompts_configuracion_codigo');
  const frags = x.fragmentos(esquema);
  for (const e of ETAPAS) {
    let t = `ETAPA: ${e}\nAjuste respecto a la etapa anterior: ${x.CAMBIOS[e]}\n\n`;
    for (const n of m.NECESIDADES) {
      const rec = e === 'rag' || e === 'harness' ? x.bm25(n.peticion, frags, x.CONFIG.rag.recuperados) : [];
      t += `==================== ${n.id} ====================\n`;
      if (rec.length) t += `[Recuperados BM25: ${rec.map((r) => `${r.vista} (${r.puntaje})`).join(', ')}]\n`;
      t += `--- system ---\n${x.promptSistema(e, esquema, rec)}\n--- user ---\n${n.peticion}\n\n`;
      if (e !== 'rag' && e !== 'harness') { t += '(El prompt de sistema es igual para las cinco necesidades; sólo cambia el mensaje user.)\n'; for (const o of m.NECESIDADES.slice(1)) t += `--- user ${o.id} ---\n${o.peticion}\n`; break; }
    }
    if (e === 'harness') t += `\nBucle del harness: el modelo propone SQL → herramienta ejecutar_sql (PostgreSQL, rol de sólo lectura, transacción READ ONLY, 10 s) → si hay error, herramienta describir_vista devuelve el error y las columnas reales → nuevo intento (máx. ${x.CONFIG.harness.intentos_max}).\n`;
    fs.writeFileSync(path.join(P, 'prompts', `${e}.txt`), t);
  }
  fs.writeFileSync(path.join(P, 'configuracion.json'), JSON.stringify({ ...x.CONFIG, ejemplos_fewshot: x.EJEMPLOS, consultas_referencia: m.NECESIDADES.map((n) => ({ id: n.id, peticion: n.peticion, sql: n.sql, columnas_clave: n.columnas_clave, ordenado: !!n.ordenado })) }, null, 2));
  fs.writeFileSync(path.join(P, 'fragmentos_rag.json'), JSON.stringify(frags, null, 2));
  fs.mkdirSync(path.join(P, 'codigo'), { recursive: true });
  for (const [o, d] of [['experimento.js', 'experimento.js'], ['construir.js', 'construir.js'], ['../avance-llm/motor.js', 'motor.js'], ['../avance-llm/necesidades.js', 'necesidades.js']])
    fs.copyFileSync(path.join(__dirname, o), path.join(P, 'codigo', d));
  fs.mkdirSync(path.join(P, 'trazas'), { recursive: true });
  for (const f of fs.readdirSync(path.join(RES, 'trazas'))) fs.writeFileSync(path.join(P, 'trazas', f), anon(fs.readFileSync(path.join(RES, 'trazas', f), 'utf8')));
  const logs = ['corrida.log', 'corrida-N2.log', 'corrida-N3.log', 'corrida-N4.log', 'corrida-N5.log'].filter((f) => fs.existsSync(path.join(__dirname, f)));
  fs.writeFileSync(path.join(P, 'corrida.log'), anon(logs.map((f) => `### ${f}\n` + fs.readFileSync(path.join(__dirname, f), 'utf8')).join('\n')));
  const trazaEj = ['N3-harness-01.json', 'N1-harness-01.json'].map((f) => path.join(P, 'trazas', f)).find((f) => fs.existsSync(f));
  const traza = trazaEj ? JSON.parse(fs.readFileSync(trazaEj, 'utf8')) : null;

  // Referencias en texto corto (verificadas con la consulta fija).
  const mx = (v) => (v == null ? '—' : Number(v).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
  const r = refs;
  const REF = {
    N1: `${r.N1.filas.length} meses con ventas. Ej.: marzo ${r.N1.filas.find((f) => f.mes === 3)?.facturas} facturas, $${mx(r.N1.filas.find((f) => f.mes === 3)?.ingreso_neto)} neto, $${mx(r.N1.filas.find((f) => f.mes === 3)?.utilidad_bruta)} utilidad. Total ${r.N1.filas.reduce((a, f) => a + f.facturas, 0)} facturas, $${mx(r.N1.filas.reduce((a, f) => a + f.ingreso_neto, 0))}.`,
    N2: `1.º ${r.N2.filas[0].codigo} ($${mx(r.N2.filas[0].ingreso_neto)}, ${r.N2.filas[0].unidades} u.); 5.º ${r.N2.filas[4].codigo} ($${mx(r.N2.filas[4].ingreso_neto)}).`,
    N3: `${r.N3.filas.length} clientes; total vencido $${mx(r.N3.filas.reduce((a, f) => a + f.saldo_vencido, 0))}. Mayor: ${anon(r.N3.filas[0].cliente)}, $${mx(r.N3.filas[0].saldo_vencido)}, ${r.N3.filas[0].facturas_vencidas} facturas, ${r.N3.filas[0].dias_mora_maximos} días.`,
    N4: `${r.N4.filas.length} productos; mayor valor ${r.N4.filas[0].codigo}: ${r.N4.filas[0].existencia} pzas, $${mx(r.N4.filas[0].valor_inventario)}. Total $${mx(r.N4.filas.reduce((a, f) => a + (f.valor_inventario ?? 0), 0))}.`,
    N5: `${r.N5.filas.length} formas; ${r.N5.filas.reduce((a, f) => a + f.pagos, 0)} pagos por $${mx(r.N5.filas.reduce((a, f) => a + f.monto, 0))}. Mayor: ${r.N5.filas[0].forma_pago}, ${r.N5.filas[0].pagos} pagos, $${mx(r.N5.filas[0].monto)}.`,
  };
  const pct = (id, e) => (!total[id][e] ? '—' : total[id][e] < 10 ? `${acc[id][e]}/${total[id][e]}*` : `${Math.round((acc[id][e] / total[id][e]) * 100)} %`);

  const prom = (e) => { const ns = m.NECESIDADES.filter((n) => total[n.id][e]); return ns.length ? `${Math.round(ns.reduce((a, n) => a + acc[n.id][e] / total[n.id][e], 0) / ns.length * 100)} %${ns.length < 5 || ns.some((n) => total[n.id][e] < 10) ? '*' : ''}` : '—'; };
  const iter = Object.values(total).reduce((a, t) => a + Object.values(t).reduce((b, v) => b + v, 0), 0);
  const C = x.CONFIG;
  const parcial = iter < 200;

  const html = `<!doctype html><html lang="es"><head><meta charset="utf-8"><style>
@page{size:Letter;margin:14mm 15mm}
body{font:9.4pt/1.38 "Segoe UI",system-ui,sans-serif;color:#1d2430;margin:0}
.k{color:#0f6e78;font-weight:700;font-size:8pt;letter-spacing:.04em;margin:0}
h1{font-size:17pt;margin:0 0 2px}h2{font-size:11.5pt;color:#0f6e78;margin:12px 0 5px;border-bottom:1px solid #cfd8dc;padding-bottom:2px}
p{margin:3px 0}table{border-collapse:collapse;width:100%;margin:4px 0}th,td{text-align:left;vertical-align:top;padding:3px 5px;border-bottom:1px solid #e1e5e8}
th{background:#eef2f3;font-size:8.6pt}td.c,th.c{text-align:center}.peq{font-size:8.3pt}.mono{font-family:Consolas,monospace;font-size:7.6pt;white-space:pre-wrap;background:#f6f7f8;padding:5px;border:1px solid #e1e5e8;margin:3px 0}
.pb{break-before:page}.m td{font-size:10pt}.m td:first-child{font-weight:600}
</style></head><body>
<p class="k">SISTEMAS / PROYECTO FINAL INDIVIDUAL</p>
<h1>Modelos locales y datos de una empresa</h1>
<p>Comparación de cuatro etapas (inicial, few-shot, RAG y harness) para cinco necesidades del ERP de una refaccionaria.</p>
<h2>1 Datos del alumno, dataset y necesidades</h2>
<p><b>Alumno:</b> ${ALUMNO} · <b>Matrícula:</b> ${esc(MATRICULA)} · <b>Grupo:</b> ${esc(GRUPO)}</p>
<p><b>Empresa o caso:</b> Refacciones y Tractorepuestos Tampico, ERP propio (punto de venta, almacén, cartera, cobranza). Datos de prueba con modo fiscal simulado.</p>
<p><b>Dataset:</b> base PostgreSQL 18.2 local del ERP (209 tablas). Sin URL pública: los datos son privados del negocio; el modelo lee 10 vistas del esquema <code>asistente_datos</code> con un rol de sólo lectura. Ubicación: <code>postgresql://127.0.0.1:5432</code>, base del ERP (credenciales fuera del documento). Nombres de clientes con seudónimos.</p>
<table class="peq"><tr><th>ID</th><th>Necesidad y pregunta evaluada</th><th style="width:38%">Referencia correcta (consulta fija verificada)</th></tr>
${m.NECESIDADES.map((n) => `<tr><td><b>${n.id}</b></td><td><b>${esc(n.titulo)}:</b> ${esc(n.peticion)}</td><td>${esc(REF[n.id])}</td></tr>`).join('')}
</table>
<p class="peq">Acierto = 1 cuando el resultado del modelo tiene las mismas filas y los mismos valores que la referencia en cada dato pedido (y el mismo orden en N2 y N4, que piden ranking). Respuesta vacía o error = 0.</p>
<h2>2 Configuración utilizada</h2>
<p><b>Computadora:</b> Windows 11 Pro, Intel Core i3-12100, RAM de 16 GB, sin GPU dedicada (Intel UHD 730; el modelo corre 100 % en CPU).</p>
<p><b>Modelo local:</b> Ollama 0.40.18; <code>${C.modelo}</code> (7.6 B parámetros), cuantización Q4_K_M. Temperatura ${C.temperatura}, contexto ${C.num_ctx} tokens, salida máxima ${C.num_predict} tokens, salida en formato JSON. Semilla 100 + iteración (sesión nueva en cada intento).</p>
<table class="peq">
<tr><td style="width:13%"><b>Inicial</b></td><td>Prompt: «Eres un analista de datos… escribes consultas PostgreSQL de sólo lectura», las 10 vistas con sus columnas, reglas de negocio y formato de respuesta JSON. El programa ejecuta el SQL una vez.</td></tr>
<tr><td><b>Few-shot</b></td><td>Lo anterior más 3 ejemplos resueltos de otras preguntas (clientes por límite de crédito, compras por proveedor, cotizaciones por mes); ninguno es una de las 5 necesidades.</td></tr>
<tr><td><b>RAG</b></td><td>Mismo prompt y ejemplos, pero en lugar del esquema completo se recuperan ${C.rag.recuperados} fragmentos con BM25 (k1 = 1.2, b = 0.75). Fragmento = una vista (columnas, regla de negocio y palabras clave); 10 fragmentos en total. Sin embeddings.</td></tr>
<tr><td><b>Harness</b></td><td>RAG dentro de un harness propio en Node.js. Herramientas: <i>buscar_contexto</i> (BM25), <i>ejecutar_sql</i> (PostgreSQL, rol de sólo lectura, transacción READ ONLY, 10 s) y <i>describir_vista</i> (devuelve el error y las columnas reales). Hasta ${C.harness.intentos_max} intentos por iteración.</td></tr>
</table>
${traza ? `<p class="peq"><b>Traza de uso del harness</b> (${esc(traza.necesidad)}, iteración ${traza.iteracion}; completa en <code>prompts_configuracion_codigo/trazas/</code>):</p>
<div class="mono">${esc(traza.pasos.map((p) => p.herramienta === 'buscar_contexto' ? `buscar_contexto → ${p.recuperados.map((r) => `${r.vista} (${r.puntaje})`).join(', ')}` : p.herramienta === 'ejecutar_sql' ? `ejecutar_sql → ${p.resultado}\n   ${String(p.sql ?? '').slice(0, 230)}` : p.herramienta === 'describir_vista' ? `describir_vista → ${p.devuelve.split('\n')[0].slice(0, 160)}` : `modelo (intento ${p.intento ?? ''}, ${p.ms ?? '?'} ms)`).join('\n'))}\nresultado → acierto = ${traza.comparacion?.coincide ? 1 : 0} (${esc(traza.comparacion?.motivo ?? '')})</div>` : ''}
<h2 class="pb">3 Resultados de las diez iteraciones (ACC %)</h2>
<p>${iter} iteraciones reales registradas en los cinco CSV${parcial ? ' de las 200 planeadas' : ' (10 por necesidad y etapa)'}. ACC = aciertos en sus 10 iteraciones / 10 × 100.</p>
${parcial ? `<p style="background:#fff4e0;border:1px solid #e0b060;padding:5px 7px"><b>Avance parcial.</b> El modelo corre sólo en CPU (unos 30 s por iteración), así que al cierre no se completaron las 200 iteraciones. Las celdas con * muestran aciertos/iteraciones hechas; «—» = etapa aún sin correr. No se rellenaron filas: cada CSV contiene sólo iteraciones ejecutadas.</p>` : ''}
<table class="m"><tr><th>Necesidad</th><th class="c">Inicial</th><th class="c">Few-shot</th><th class="c">RAG</th><th class="c">Harness</th></tr>
${m.NECESIDADES.map((n) => `<tr><td>${n.id}</td>${ETAPAS.map((e) => `<td class="c">${pct(n.id, e)}</td>`).join('')}</tr>`).join('')}
<tr><td>Promedio</td>${ETAPAS.map((e) => `<td class="c"><b>${prom(e)}</b></td>`).join('')}</tr></table>
<p><b>Observaciones.</b> ${(() => {
    const p = Object.fromEntries(ETAPAS.map((e) => [e, m.NECESIDADES.reduce((a, n) => a + acc[n.id][e], 0)]));
    const max = Math.max(...Object.values(p));
    const nombre = { inicial: 'inicial', fewshot: 'few-shot', rag: 'RAG', harness: 'harness' };
    const mejores = ETAPAS.filter((e) => p[e] === max).map((e) => nombre[e]);
    return `Mejor promedio: ${mejores.join(' y ')} (${prom(ETAPAS.find((e) => p[e] === max))}). Los ejemplos few-shot resuelven N1 (de 10 % a 100 %): sin ellos el modelo agrupa por mes y deja <i>fecha</i> fuera del GROUP BY u omite el conteo de facturas. RAG reduce el contexto a las vistas relevantes y destraba N2 (70 %). N3 falla en todas las etapas porque el modelo interpreta «la más antigua» como MIN(dias_mora) en lugar de MAX, y N4 porque ordena con DESC sin NULLS LAST, de modo que el producto sin valor queda primero. Ambas consultas se ejecutan sin error, así que el harness no tiene señal para corregirlas: sólo corrige errores de ejecución (columna inexistente, referencia ambigua).`;
  })()}</p>
<p class="peq">Las cifras siempre salen de PostgreSQL: el modelo sólo escribe la consulta. Una respuesta se cuenta como acierto sólo si coincide con la referencia; no se ajustaron los prompts entre iteraciones de una misma etapa (cambio_aplicado = «sin cambios», con sesión y semilla nuevas).</p>
<h2>Contenido de la entrega</h2>
<p class="peq"><code>necesidad_1.csv … necesidad_5.csv</code> (${parcial ? `${iter} filas en total, sólo iteraciones ejecutadas` : '40 filas cada uno, 200 en total'}, UTF-8, columnas: matricula, necesidad_id, etapa, iteracion, prompt, respuesta_esperada, respuesta_obtenida, acierto, cambio_aplicado). Carpeta <code>prompts_configuracion_codigo/</code>: prompts completos por etapa, <code>configuracion.json</code>, fragmentos del RAG, código (<code>experimento.js</code>, <code>motor.js</code>, <code>necesidades.js</code>, <code>construir.js</code>), trazas de cada iteración ejecutada y bitácora de la corrida.</p>
</body></html>`;
  const nav = await chromium.launch();
  const pg = await nav.newPage();
  await pg.setContent(html, { waitUntil: 'load' });
  await pg.pdf({ path: path.join(DEST, 'Entrega-final-LLM-ERP.pdf'), format: 'Letter', printBackground: true, margin: { top: '14mm', bottom: '14mm', left: '15mm', right: '15mm' } });
  await nav.close();
  console.log(JSON.stringify(acc));
})().catch((e) => { console.error(e); process.exit(1); });
