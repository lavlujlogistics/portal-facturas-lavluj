'use strict';
/**
 * Base de datos SQLite del Portal de Facturas Lavluj.
 * Un solo archivo (data/facturas.db). Sin servicios externos.
 *
 * Incluye la BITÁCORA de actividad: cada acción relevante (crear, editar,
 * timbrar, cancelar, login, crear usuario…) queda registrada con el usuario
 * que la hizo y la fecha/hora, para saber quién hizo cada factura.
 */
const path = require('path');
const fs = require('fs');

// better-sqlite3 (nativo, rápido) con respaldo al SQLite integrado de Node
// (node:sqlite, Node >= 22) por si el binario nativo no está disponible.
function abrirDb(ruta) {
  try {
    const Better = require('better-sqlite3');
    return new Better(ruta);
  } catch {
    const { DatabaseSync } = require('node:sqlite');
    return new DatabaseSync(ruta);
  }
}

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });

const db = abrirDb(path.join(DATA_DIR, 'facturas.db'));
db.exec('PRAGMA journal_mode = WAL');
db.exec('PRAGMA foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS usuarios (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nombre TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  rol TEXT NOT NULL DEFAULT 'facturista' CHECK (rol IN ('admin','facturista')),
  activo INTEGER NOT NULL DEFAULT 1,
  creado_por INTEGER REFERENCES usuarios(id),
  creado_en TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sesiones (
  token TEXT PRIMARY KEY,
  usuario_id INTEGER NOT NULL REFERENCES usuarios(id),
  creado_en TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS clientes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  razon_social TEXT NOT NULL,
  rfc TEXT NOT NULL UNIQUE,
  regimen_fiscal TEXT NOT NULL DEFAULT '',
  codigo_postal TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  activo INTEGER NOT NULL DEFAULT 1,
  creado_por INTEGER REFERENCES usuarios(id),
  creado_en TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS facturas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  serie TEXT NOT NULL DEFAULT 'A',
  folio INTEGER NOT NULL,
  cliente_id INTEGER NOT NULL REFERENCES clientes(id),
  fecha TEXT NOT NULL,
  forma_pago TEXT NOT NULL DEFAULT '03',
  metodo_pago TEXT NOT NULL DEFAULT 'PUE' CHECK (metodo_pago IN ('PUE','PPD')),
  uso_cfdi TEXT NOT NULL DEFAULT 'G03',
  moneda TEXT NOT NULL DEFAULT 'MXN',
  tipo TEXT NOT NULL DEFAULT 'I',
  subtotal REAL NOT NULL DEFAULT 0,
  iva REAL NOT NULL DEFAULT 0,
  ret_iva REAL NOT NULL DEFAULT 0,
  ret_isr REAL NOT NULL DEFAULT 0,
  total REAL NOT NULL DEFAULT 0,
  estatus TEXT NOT NULL DEFAULT 'borrador' CHECK (estatus IN ('borrador','timbrada','cancelada')),
  uuid TEXT NOT NULL DEFAULT '',
  xml_timbrado TEXT NOT NULL DEFAULT '',
  idempotency_key TEXT NOT NULL DEFAULT '',
  motivo_cancelacion TEXT NOT NULL DEFAULT '',
  creado_por INTEGER NOT NULL REFERENCES usuarios(id),
  creado_en TEXT NOT NULL DEFAULT (datetime('now')),
  actualizado_en TEXT NOT NULL DEFAULT (datetime('now')),
  timbrado_por INTEGER REFERENCES usuarios(id),
  timbrado_en TEXT,
  cancelado_por INTEGER REFERENCES usuarios(id),
  cancelado_en TEXT,
  UNIQUE (serie, folio)
);
CREATE INDEX IF NOT EXISTS idx_fact_cliente ON facturas(cliente_id);
CREATE INDEX IF NOT EXISTS idx_fact_estatus ON facturas(estatus);

CREATE TABLE IF NOT EXISTS conceptos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  factura_id INTEGER NOT NULL REFERENCES facturas(id) ON DELETE CASCADE,
  clave_prod_serv TEXT NOT NULL DEFAULT '',
  clave_unidad TEXT NOT NULL DEFAULT 'E48',
  cantidad REAL NOT NULL DEFAULT 1,
  descripcion TEXT NOT NULL DEFAULT '',
  valor_unitario REAL NOT NULL DEFAULT 0,
  importe REAL NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_conc_factura ON conceptos(factura_id);

CREATE TABLE IF NOT EXISTS complementos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  factura_id INTEGER NOT NULL REFERENCES facturas(id) ON DELETE CASCADE,
  tipo TEXT NOT NULL CHECK (tipo IN ('carta_porte','nota_credito','complemento_pago')),
  fecha TEXT NOT NULL DEFAULT '',
  monto REAL NOT NULL DEFAULT 0,
  datos TEXT NOT NULL DEFAULT '{}',
  creado_por INTEGER NOT NULL REFERENCES usuarios(id),
  creado_en TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_comp_factura ON complementos(factura_id);

CREATE TABLE IF NOT EXISTS bitacora (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  usuario_id INTEGER REFERENCES usuarios(id),
  usuario_nombre TEXT NOT NULL DEFAULT '',
  accion TEXT NOT NULL,
  entidad TEXT NOT NULL DEFAULT '',
  entidad_id INTEGER,
  detalle TEXT NOT NULL DEFAULT '',
  creado_en TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_bit_factura ON bitacora(entidad, entidad_id);
CREATE INDEX IF NOT EXISTS idx_bit_usuario ON bitacora(usuario_id);
`);

/** Registra una acción en la bitácora con el usuario responsable. */
function registrarBitacora(usuario, accion, entidad, entidadId, detalle = '') {
  db.prepare(`INSERT INTO bitacora (usuario_id, usuario_nombre, accion, entidad, entidad_id, detalle)
              VALUES (?, ?, ?, ?, ?, ?)`)
    .run(usuario ? usuario.id : null, usuario ? (usuario.nombre || usuario.email || '') : '',
      accion, entidad || '', entidadId || null, String(detalle).slice(0, 1000));
}

module.exports = { db, DATA_DIR, registrarBitacora };
