# Pendientes

La tanda de exactitud quedó cerrada con la v104 (noviembre de 2026).
Lo que sigue se arma cuando haya **unos 15 reportes de El Abanico** (contados desde el 1 de noviembre de 2026).

## 1. Vista de error de El Abanico (Fase 5)

Comparar lo que mostró la app con lo que vio la gente (`obs`), reporte por reporte:

- Error promedio y cuántas veces acertó (por ejemplo, a menos de un 15 %).
- Separado por:
  - dirección del swell (`sd`), con **los días de swell del sur (menos de 210°) aparte**, porque ahí es donde más se diferencian los dos cálculos;
  - marea (`tn`: 0 baja … 1 alta);
  - origen (`src`: «agua» o «camara»).
- Solo reportes nuevos: `v` ≥ 99 (antes no existía `sg`).

## 2. Comparación entre `sh` y `sg`

- `sh` = lo que mostraba la app (cálculo oficial).
- `sg` = lo que habría mostrado el cálculo con la forma real de la playa (modo sombra, `geo` de El Abanico).
- Con 15 reportes o más, **el que acierte más pasa a ser el oficial**.
- Revisar sobre todo con swell del sur (menos de 210°) y del suroeste (215°–245°). La regla actual es que, con swell del suroeste, El Abanico queda entre 0,9 y 1,1 veces Aguas Blancas.

## 3. Revisión del viento con los reportes

- Reportes nuevos de tipo `w` (desde la v104):
  - `wo` = el viento que vio la persona: Terral, Cruzado, Del mar o Glassy;
  - `wk` = el tipo de viento que decía la app;
  - `ws` = los nudos que decía la app.
- Ver cuántas veces coincide `wo` con `wk`, y si la app se pasa o se queda corta (por ejemplo, dice «Del mar» cuando estaba glassy).
- Con eso, decidir si la corrección de la estación de Concón para Maitencillo queda en la mitad (v102), sube o baja.
  Hoy: fuerza 40 %, dirección 20 %, ajuste «ahora» con la mitad del peso y como mucho ×1,3.

## Recordatorios

- Los reportes del servidor solo se borran con «Deshacer» (v103). Borrar la app o cambiar de teléfono no los borra.
- Cada cambio va en su propio commit. La versión (`APP_V` en `index.html` y `CACHE` en `sw.js`) sube junta.
