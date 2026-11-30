# Portal de Facturas Lavluj — paquete portable para hospedaje propio

Portal interno de facturación CFDI de **LAVLUJ LOGISTICS** (RFC LLO120621HK6,
régimen 624, CP 84094, CSD 00001000000729502025), pensado para que **varias
personas timbren** y siempre se sepa **quién hizo cada factura**.

## Qué hace

- **Usuarios con correo + contraseña** (hash bcrypt) y roles
  **administrador / facturista**. La primera cuenta se crea desde la página y
  queda como administrador; después el registro público se cierra y solo el
  admin crea o desactiva cuentas.
- **Facturas CFDI de ingreso**: catálogo de clientes (RFC, razón social,
  régimen, CP fiscal), conceptos con totales en vivo (subtotal, IVA 16%,
  retención IVA 4%, retención ISR 1.25%, total), forma/método de pago, uso
  CFDI, moneda MXN, serie A con folio consecutivo. Estados: **borrador /
  timbrada / cancelada** (cancelación con motivo SAT 01–04).
- **XML CFDI 4.0** generado y descargable por factura (si ya se timbró, se
  descarga el XML timbrado que devolvió Facter).
- **Complementos básicos** ligados a la factura: Carta Porte 3.1 (captura de
  ubicaciones, mercancía y transporte; se incluye en el XML generado),
  notas de crédito y complementos de pago (registro con monto y fecha).
- **BITÁCORA / AUDITORÍA**: cada factura guarda **creado_por, timbrado_por y
  cancelado_por** (usuario + fecha/hora), con «Historial» por factura, y una
  **bitácora global** de actividad (crear/editar/timbrar/cancelar/login/
  crear usuario…) visible solo para el administrador.
- **Timbrado con Facter**: el botón «Timbrar» llama server-side a la API de
  Facter (`POST /cfdis`, con `Idempotency-Key`) usando la variable de entorno
  **`FACTER_API_KEY`**. La llave **nunca** está en el código ni en el repo.
  Sin llave o con saldo 0, el botón muestra el mensaje y la factura queda en
  borrador. Al timbrar se guardan UUID y XML y la bitácora registra quién
  timbró. En «Configuración» se ve el saldo de timbres de la API.

## Correr localmente

```bash
npm install
npm start          # http://localhost:3000
```

Al abrirlo por primera vez, la página pide crear la cuenta de administrador.

## Despliegue (Render)

1. Crear el servicio desde este repo con el `render.yaml` incluido (Docker,
   plan Starter, disco persistente de 1 GB en `/app/data`).
2. En el panel de Render, capturar **`FACTER_API_KEY`** (la llave de la API de
   Facter, de *Mi cuenta → API*) cuando se quiera timbrar. Sin ella el portal
   funciona igual, pero el timbrado queda deshabilitado.
3. Abrir la URL y crear de inmediato la primera cuenta (administrador).

> ⚠️ El disco debe ser **persistente**: la base SQLite vive en `/app/data`.

## Variables de entorno

| Variable | Uso |
|---|---|
| `PORT` | Puerto (Render lo inyecta). |
| `DATA_DIR` | Carpeta de la base de datos (default `data/`; en Docker `/app/data`). |
| `FACTER_API_KEY` | Llave de la API de Facter para timbrar (solo en el servidor). |
| `FACTER_BASE_URL` | Opcional: base de la API (default producción). |

## Estructura

| Pieza | Detalle |
|---|---|
| `server/` | Node.js + Express + SQLite: `index.js` (API), `db.js` (esquema + bitácora), `xml.js` (totales y XML CFDI 4.0), `facter.js` (cliente de la API de Facter). |
| `public/` | Pantallas en HTML/CSS/JS sin frameworks, con el logo y la marca Lavluj. |
| `data/` | Se crea sola al arrancar: `facturas.db` (SQLite). |
