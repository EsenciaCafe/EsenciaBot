# Esencia en Apple Watch (Complicator)

Conexión de solo lectura para el día actual en `Atlantic/Canary`. Código mantenido
en EsenciaBot; la nueva Edge Function se despliega en el proyecto Supabase donde
ya se ejecuta el bot. No cambia el TPV, no escribe datos y no sustituye la antigua
función `watch-sales-summary`.

## Configuración en Complicator

Crear dos puntos mediante **Custom API** con la misma URL:

`https://tbqvypdxcgeofsmiqmuo.supabase.co/functions/v1/esencia-watch-summary`

| Campo | Ventas | Vaciados |
| --- | --- | --- |
| Name | Vendido hoy | Vaciado hoy |
| JSON Path | vendido | vaciado |
| Format | Plain | Plain |
| Interval | 5 minutes | 5 minutes |
| Show Label | Activado | Activado |

En ambos, **Add Header**: nombre `X-Esencia-Watch-Token`, valor la clave privada
del reloj entregada al propietario. No poner la clave en la URL. Pulsar **Test URL**
y guardar; elegir cada punto en una complicación de la esfera.

Los importes llegan ya formateados en euros; `Currency` puede aplicar otra moneda.
La app solicita actualizaciones cada cinco minutos, pero watchOS decide cuándo
ejecutarlas: no existe garantía de actualización instantánea. Si falla la conexión,
la app puede conservar un valor anterior; consultar el bot/panel para confirmar.

## Datos y seguridad

- `vendido`: ventas netas de devoluciones, excluyendo tickets anulados.
- `vaciado`: importe de vaciados incluidos en estadísticas; excluye «no contar».
- `fecha`: día natural de Canarias, no día de apertura de caja.
- `actualizado`: inicio de la consulta, en UTC.
- `vendidoImporte`, `vaciadoImporte`: importes numéricos en euros.
- `tarjetaImporte`, `efectivoImporte`, `otrosImporte`: desglose neto de las ventas,
  sin propinas, con devoluciones y pagos mixtos. Tarjeta regalo va en otros,
  nunca se confunde con tarjeta bancaria. Si un ticket no cuadra con sus pagos,
  se asigna a otros y `desgloseCompleto` es false.
- `tickets`, `vaciados`: contadores separados.
- No se suman los vaciados a dinero cobrado. No se exponen productos, mesas,
  empleados, clientes ni credenciales de las bases de datos.
- Si una fuente falla o alcanza el límite de lectura, devuelve HTTP 503, no ceros.
- No hay autenticación Supabase del cliente: `verify_jwt=false` es intencionado.
  El handler verifica una credencial propia antes de consultar cualquier dato.
- Quien tenga la clave puede leer los totales diarios. No compartirla ni publicarla.

## Despliegue y revocación

Generar una clave aleatoria de 32 bytes representada como 64 caracteres hexadecimales.
Guardar únicamente su hash SHA-256 hexadecimal en el secreto
`ESENCIA_WATCH_TOKEN_HASH`. La clave original queda en `.env.watch` local, ignorado
por Git; nunca guardarla en el repositorio ni en los archivos públicos de la web.

Desplegar **solo** esta función:

```sh
npx supabase functions deploy esencia-watch-summary --remote=tbqvypdxcgeofsmiqmuo --no-verify-jwt --use-api
node --test tests/*.test.mjs
```

Para revocar, sustituir `ESENCIA_WATCH_TOKEN_HASH` por el hash de una nueva clave y
actualizar el header en los dos puntos de Complicator. No tocar
`WATCH_SUMMARY_TOKEN_HASH`, que pertenece a la conexión antigua.

Comprobar HTTP 401 sin clave y con clave incorrecta, HTTP 200 con la correcta y
que `fecha` sea el día actual en Canarias antes de entregar la configuración.

El mismo endpoint es compatible con el [widget Scriptable para iPhone](scriptable.md).
