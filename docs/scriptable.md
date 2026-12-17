# Esencia Hoy · Scriptable para iPhone

Script: [Esencia Hoy.js](../scriptable/Esencia%20Hoy.js). Usa el endpoint privado
del reloj; no requiere servicios de pago nuevos ni cuenta Apple Developer.

## Instalar

1. En Scriptable, crear un script nuevo llamado **Esencia Hoy** y pegar el contenido
   completo de `scriptable/Esencia Hoy.js`.
2. Ejecutarlo con ▶. Pegar el valor de `WATCH_TOKEN` del archivo privado `.env.watch`
   del propietario (la misma clave que Complicator). No pegar `WATCH_TOKEN=` ni
   una clave de Supabase. Se verifica antes de guardarse en el llavero.
3. En el menú, **Ver widget** permite una previsualización aproximada.
4. Mantener pulsada la pantalla de bloqueo → **Personalizar** → pantalla de bloqueo
   → añadir widgets → **Scriptable** → elegir el **rectangular**.
5. Tocar el widget mientras se edita y seleccionar el script **Esencia Hoy**.
   Dejar el parámetro vacío para el resumen.

Muestra cuatro líneas, usando la tipografía y color del sistema:

```text
ESENCIA · día/mes hora
Vendido  [importe €]
Vaciado  [importe €]
T [tarjeta €] · E [efectivo €]
```

Para un segundo widget más legible de pagos, usar el mismo script y poner
`pagos` en **Parameter / Parámetro**. Muestra tarjeta, efectivo y otros.
El modo circular pide usar el rectangular; no cabe el resumen de cuatro métricas.
El modo de una línea muestra fecha, vendido y vaciado, sujeto al espacio disponible.

## Cómo interpretar las cifras

- Día natural de **Canarias**, aunque el iPhone esté en otra zona horaria.
- Vendido: ventas netas de devoluciones, sin propinas. No es el efectivo de caja.
- Vaciado: solo vaciados incluidos en estadísticas; no suma los «no contar».
- T y E: parte de las ventas pagada en tarjeta bancaria y efectivo respectivamente.
  Se descuentan las devoluciones y se respetan pagos mixtos/correcciones del TPV.
- Un `*` indica otros métodos/sin asignar o un desglose que requiere revisión.
  Tocar el widget abre el script y consulta el detalle, incluido otros/sin asignar.
  No se inventa una distribución cuando faltan datos o los pagos no cuadran.
- Los vaciados permanecen separados: no son dinero cobrado.

## Actualización, privacidad y errores

Solicita actualizarse a partir de cinco minutos. **iOS decide cuándo ejecutarlo**;
no se garantiza tiempo real. La fecha y hora visibles corresponden a la consulta,
no al momento de mirar el teléfono. Si iOS no lo ejecuta al cambiar el día, puede
seguir mostrando la instantánea anterior con su fecha: tocar para consultar de nuevo.

Ante fallo de red, solo reutiliza una respuesta de hoy de menos de una hora,
marcada **CACHÉ**. Sin esa copia, muestra **Sin datos actuales**, nunca un cero
inventado. Una clave rechazada elimina la copia y pide revisar la clave.
Tras reiniciar el iPhone, puede ser necesario desbloquearlo para acceder al llavero.

La clave y la copia del resumen se guardan mediante `Keychain`, no se publican
en el script ni se incluyen en URLs. Los importes **sí quedan visibles en la pantalla
bloqueada** a quien mire el teléfono. En el script se puede elegir **Cambiar clave**;
la revocación del acceso requiere rotar el secreto del endpoint (ver apple-watch.md).

## Verificación

Pruebas automatizadas con un entorno simulado de Scriptable: contenido de las
cuatro métricas, autenticación, caché, cambio de día, datos incompletos, instalación
y familias de widget. Pruebas del servidor para pagos mixtos, propinas, devoluciones
y pagos sin asignar. El renderizado nativo y su ajuste al fondo/tamaño de letra
requieren comprobación final en el iPhone: una simulación no sustituye esa prueba.

Referencias: [ListWidget](https://scriptable.app/docs/reference/listwidget/),
[Keychain](https://scriptable.app/docs/reference/keychain/).
