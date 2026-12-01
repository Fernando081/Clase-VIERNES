/* Cinco necesidades mínimas del negocio en formato petición–necesidad.
   Cada una se contesta con la base del ERP (esquema asistente_datos, vistas de sólo lectura
   que ya aplican las reglas de negocio: ingreso neto, cartera, disponible, etc.). */

const NECESIDADES = [
  {
    id: 'N1',
    // Datos que pide la petición; con ellos se compara la respuesta del LLM (si la petición pide un orden, la primera columna lo fija).
    columnas_clave: ['mes', 'facturas', 'ingreso_neto', 'utilidad_bruta'],
    titulo: 'Ventas y utilidad por mes',
    rol: 'Gerente general',
    peticion:
      'Dame el número de facturas, el ingreso neto sin IVA y la utilidad bruta de cada mes de 2026.',
    necesidad:
      'Saber en qué meses vendió más el mostrador y si la utilidad acompaña al ingreso, para planear compras y metas.',
    vistas: ['ventas'],
    sql: `SELECT mes,
       COUNT(*)::int            AS facturas,
       SUM(ingreso_neto)        AS ingreso_neto,
       SUM(utilidad_bruta)      AS utilidad_bruta
  FROM asistente_datos.ventas
 WHERE anio = 2026
 GROUP BY mes
 ORDER BY mes`,
  },
  {
    id: 'N2',
    // Datos que pide la petición; con ellos se compara la respuesta del LLM (si la petición pide un orden, la primera columna lo fija).
    ordenado: true,
    columnas_clave: ['producto', 'unidades', 'ingreso_neto', 'utilidad_bruta'],
    titulo: 'Productos que más ingreso generan',
    rol: 'Encargado de compras',
    peticion:
      'Dame los 5 productos con mayor ingreso neto en 2026, con sus unidades vendidas y su utilidad bruta.',
    necesidad:
      'Asegurar existencia de las piezas que sostienen la venta y negociar mejor precio con su proveedor.',
    vistas: ['ventas_detalle'],
    sql: `SELECT codigo,
       producto,
       SUM(unidades)       AS unidades,
       SUM(ingreso_neto)   AS ingreso_neto,
       SUM(utilidad_bruta) AS utilidad_bruta
  FROM asistente_datos.ventas_detalle
 WHERE anio = 2026
 GROUP BY id_producto, codigo, producto
 ORDER BY ingreso_neto DESC, id_producto
 LIMIT 5`,
  },
  {
    id: 'N3',
    // Datos que pide la petición; con ellos se compara la respuesta del LLM (si la petición pide un orden, la primera columna lo fija).
    columnas_clave: ['cliente', 'facturas_vencidas', 'saldo_vencido', 'dias_mora_maximos'],
    titulo: 'Clientes con saldo vencido',
    rol: 'Responsable de cobranza',
    peticion:
      'Dame los clientes que tienen facturas vencidas, con su saldo vencido total, cuántas facturas vencidas tienen y los días de mora de la más antigua.',
    necesidad:
      'Ordenar las llamadas de cobranza empezando por quien más debe y decidir a quién suspender el crédito.',
    vistas: ['cartera'],
    sql: `SELECT cliente,
       COUNT(*)::int        AS facturas_vencidas,
       SUM(saldo_pendiente) AS saldo_vencido,
       MAX(dias_mora)       AS dias_mora_maximos
  FROM asistente_datos.cartera
 WHERE dias_mora > 0
 GROUP BY id_cliente, cliente
 ORDER BY saldo_vencido DESC, id_cliente`,
  },
  {
    id: 'N4',
    // Datos que pide la petición; con ellos se compara la respuesta del LLM (si la petición pide un orden, la primera columna lo fija).
    ordenado: true,
    columnas_clave: ['producto', 'existencia', 'disponible', 'valor_inventario'],
    titulo: 'Existencias y valor del inventario del almacén',
    rol: 'Encargado de almacén',
    peticion:
      'Dame cada producto con su existencia, su cantidad disponible y el valor de su inventario, del de mayor valor al de menor.',
    necesidad:
      'Ver dónde está el dinero del almacén TAM-01 y qué piezas están agotadas para reponerlas.',
    vistas: ['productos'],
    sql: `SELECT codigo,
       producto,
       existencia,
       disponible,
       valor_inventario
  FROM asistente_datos.productos
 ORDER BY valor_inventario DESC NULLS LAST, id_producto`,
  },
  {
    id: 'N5',
    // Datos que pide la petición; con ellos se compara la respuesta del LLM (si la petición pide un orden, la primera columna lo fija).
    columnas_clave: ['forma_pago', 'pagos', 'monto'],
    titulo: 'Cobranza por forma de pago',
    rol: 'Cajero / tesorería',
    peticion:
      'Dame, para 2026, cuántos pagos de clientes se recibieron y el monto total por cada forma de pago.',
    necesidad:
      'Cuadrar la caja del punto de venta contra bancos: saber cuánto entró en efectivo y cuánto por transferencia.',
    vistas: ['pagos'],
    sql: `SELECT forma_pago,
       COUNT(*)::int AS pagos,
       SUM(monto)    AS monto
  FROM asistente_datos.pagos
 WHERE anio = 2026
 GROUP BY forma_pago
 ORDER BY monto DESC, forma_pago`,
  },
];

module.exports = { NECESIDADES };
