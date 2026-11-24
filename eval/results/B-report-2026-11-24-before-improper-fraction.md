# Conjunto B: informe

Letra: una sola persona, a mano, en las tiras impresas del protocolo (`eval/sets/B/protocol.json`).
Corridas: local `B-local-2026-11-23-pc.json` (inicio 2026-11-23T15:07:40.353Z, 960 llamadas, 2 fallas); nube `B-cloud-2026-11-24-pc.json` (inicio 2026-11-24T10:29:53.572Z, 320 llamadas, 29 fallas).

Las tres composiciones usan las mismas lecturas, con las reglas del producto: un recorte con borde impreso va a
revisión, un `word` con una lectura de Nano nunca se acepta solo, un par del mismo modelo no se acepta, y no hay
desempate.

- `local_nano_nano`: receta local: Nano por casillero + Nano con la vista.
- `local_nano_cloud`: receta local con la lectura 2 en la nube: Nano por casillero + la nube con la vista.
- `cloud`: receta de nube: un modelo con la vista + otro con la vista invertida.

Fila: un casillero en una foto. Casilleros escritos: los que el protocolo no espera en blanco, cada uno una vez.
Cota: regla de tres (3/n) sobre los casilleros escritos con alguna fila aceptada, solo con 0 errores silenciosos.
En blanco: los casilleros que el protocolo espera en blanco, y cuántos se aceptaron en blanco en alguna foto. Las
filas aceptadas cuentan todas las filas. Par igual e incorrecto: filas cuyas dos lecturas dieron el mismo valor
incorrecto.

## medir

La parte que se mide: de acá sale el número que se publica.

| Composición | Filas | Casilleros escritos | Filas aceptadas | Escritos aceptados | Errores silenciosos | Cota (3/n) | En blanco (aceptados en blanco) | Par igual e incorrecto |
|---|---|---|---|---|---|---|---|---|
| local_nano_nano | 540 | 130 | 358 (66.3%) | 106 | 12 | – | 5 (2) | 14 |
| local_nano_cloud | 540 | 130 | 317 (58.7%) | 105 | 4 | – | 5 (4) | 5 |
| cloud | 540 | 130 | 380 (70.4%) | 126 | 10 | – | 5 (5) | 10 |

## ajuste

Se informa; no se usó para ajustar instrucciones.

| Composición | Filas | Casilleros escritos | Filas aceptadas | Escritos aceptados | Errores silenciosos | Cota (3/n) | En blanco (aceptados en blanco) | Par igual e incorrecto |
|---|---|---|---|---|---|---|---|---|
| local_nano_nano | 260 | 62 | 162 (62.3%) | 45 | 0 | 6.7% (3/45) | 3 (2) | 3 |
| local_nano_cloud | 260 | 62 | 149 (57.3%) | 48 | 0 | 6.3% (3/48) | 3 (3) | 0 |
| cloud | 260 | 62 | 194 (74.6%) | 59 | 4 | – | 3 (3) | 4 |

## Errores silenciosos

- `local_nano_nano` · medir · iphone16-buena-23.jpg N23-C3: esperado «3,61», aceptado «3.67»
- `local_nano_nano` · medir · iphone16-buena-26.jpg N26-C1: esperado «89,2», aceptado «89.12»
- `local_nano_nano` · medir · iphone16-buena-35.jpg N35-C4: esperado «77%», aceptado «97»
- `local_nano_nano` · medir · iphone16-mala-23.jpg N23-C3: esperado «3,61», aceptado «3.67»
- `local_nano_nano` · medir · iphone16-mala-32.jpg N32-C1: esperado «3 5/7», aceptado «3 3/7»
- `local_nano_nano` · medir · iphone16-mala-35.jpg N35-C4: esperado «77%», aceptado «97»
- `local_nano_nano` · medir · motog32-buena-23.jpg N23-C3: esperado «3,61», aceptado «3.67»
- `local_nano_nano` · medir · motog32-buena-32.jpg N32-C1: esperado «3 5/7», aceptado «3 3/7»
- `local_nano_nano` · medir · motog32-buena-35.jpg N35-C4: esperado «77%», aceptado «97»
- `local_nano_nano` · medir · motog32-mala-23.jpg N23-C3: esperado «3,61», aceptado «3.67»
- `local_nano_nano` · medir · motog32-mala-32.jpg N32-C1: esperado «3 5/7», aceptado «3 3/7»
- `local_nano_nano` · medir · motog32-mala-35.jpg N35-C4: esperado «77%», aceptado «97»
- `local_nano_cloud` · medir · iphone16-buena-35.jpg N35-C4: esperado «77%», aceptado «97»
- `local_nano_cloud` · medir · iphone16-mala-23.jpg N23-C3: esperado «3,61», aceptado «3.67»
- `local_nano_cloud` · medir · iphone16-mala-35.jpg N35-C4: esperado «77%», aceptado «97»
- `local_nano_cloud` · medir · motog32-buena-23.jpg N23-C3: esperado «3,61», aceptado «3.67»
- `cloud` · medir · iphone16-buena-35.jpg N35-C4: esperado «77%», aceptado «97»
- `cloud` · medir · iphone16-buena-38.jpg N38-C5: esperado «8 1/2», aceptado «81/2»
- `cloud` · medir · iphone16-mala-4.jpg N4-C3: esperado «5 2/3», aceptado «52/3»
- `cloud` · medir · iphone16-mala-14.jpg N14-C4: esperado «6 5/10», aceptado «65/10»
- `cloud` · medir · iphone16-mala-23.jpg N23-C3: esperado «3,61», aceptado «3.67»
- `cloud` · medir · iphone16-mala-38.jpg N38-C5: esperado «8 1/2», aceptado «81/2»
- `cloud` · medir · motog32-buena-23.jpg N23-C3: esperado «3,61», aceptado «3.67»
- `cloud` · medir · motog32-buena-38.jpg N38-C5: esperado «8 1/2», aceptado «81/2»
- `cloud` · medir · motog32-mala-4.jpg N4-C3: esperado «5 2/3», aceptado «52/3»
- `cloud` · medir · motog32-mala-14.jpg N14-C4: esperado «6 5/10», aceptado «65/10»
- `cloud` · ajuste · iphone16-buena-18.jpg N18-C3: esperado «9 3/10», aceptado «93/10»
- `cloud` · ajuste · iphone16-mala-18.jpg N18-C3: esperado «9 3/10», aceptado «93/10»
- `cloud` · ajuste · motog32-buena-18.jpg N18-C3: esperado «9 3/10», aceptado «93/10»
- `cloud` · ajuste · motog32-mala-18.jpg N18-C3: esperado «9 3/10», aceptado «93/10»

## Opciones sin letra

En las dos partes. Todo valor aceptado en una opción sin letra, blanco incluido, es un error silencioso.

| Composición | Filas | Aceptadas | Errores silenciosos |
|---|---|---|---|
| local_nano_nano | 24 | 0 | 0 |
| local_nano_cloud | 24 | 0 | 0 |
| cloud | 24 | 0 | 0 |

## Desgloses de medir

En cada celda: filas aceptadas / filas · errores silenciosos.

### Por teléfono

| | local_nano_nano | local_nano_cloud | cloud |
|---|---|---|---|
| iphone16 | 171/270 · 6 err. | 170/270 · 3 err. | 208/270 · 6 err. |
| motog32 | 187/270 · 6 err. | 147/270 · 1 err. | 172/270 · 4 err. |

### Por luz

| | local_nano_nano | local_nano_cloud | cloud |
|---|---|---|---|
| buena | 185/270 · 6 err. | 186/270 · 2 err. | 223/270 · 4 err. |
| mala | 173/270 · 6 err. | 131/270 · 2 err. | 157/270 · 6 err. |

### Por instrumento

| | local_nano_nano | local_nano_cloud | cloud |
|---|---|---|---|
| lapiz | 182/280 · 0 err. | 169/280 · 0 err. | 203/280 · 2 err. |
| lapicera | 176/260 · 12 err. | 148/260 · 4 err. | 177/260 · 8 err. |
| marcador | 0/0 · 0 err. | 0/0 · 0 err. | 0/0 · 0 err. |

### Por estilo

| | local_nano_nano | local_nano_cloud | cloud |
|---|---|---|---|
| imprenta | 100/140 · 0 err. | 84/140 · 0 err. | 97/140 · 0 err. |
| cursiva | 99/140 · 1 err. | 89/140 · 0 err. | 106/140 · 5 err. |
| apurada | 85/120 · 8 err. | 79/120 · 4 err. | 90/120 · 3 err. |
| mano_no_dominante | 74/140 · 3 err. | 65/140 · 0 err. | 87/140 · 2 err. |

### Por tipo

| | local_nano_nano | local_nano_cloud | cloud |
|---|---|---|---|
| integer | 130/156 · 0 err. | 110/156 · 0 err. | 117/156 · 0 err. |
| decimal | 74/108 · 5 err. | 69/108 · 2 err. | 80/108 · 2 err. |
| fraction | 73/108 · 3 err. | 65/108 · 0 err. | 76/108 · 7 err. |
| percent | 48/60 · 4 err. | 38/60 · 2 err. | 42/60 · 1 err. |
| choice | 31/56 · 0 err. | 33/56 · 0 err. | 33/56 · 0 err. |
| word | 2/52 · 0 err. | 2/52 · 0 err. | 32/52 · 0 err. |

### Por ajuste del recorte (box: por sus bordes; slip: por la tira)

| | local_nano_nano | local_nano_cloud | cloud |
|---|---|---|---|
| box | 316/453 · 12 err. | 277/453 · 4 err. | 332/453 · 7 err. |
| slip | 42/87 · 0 err. | 40/87 · 0 err. | 48/87 · 3 err. |

## Refinado de los recortes

| Plataforma | Fotos | Refinadas | Sin refinar | Las sin refinar, con todos los recortes a revisión |
|---|---|---|---|---|
| web | 160 | 151 | 9 | sí |
| ios | 160 | 151 | 9 | sí |

Sin refinar en la web: iphone16-buena-1.jpg, iphone16-buena-37.jpg, iphone16-mala-3.jpg, iphone16-mala-8.jpg, iphone16-mala-9.jpg, iphone16-mala-15.jpg, iphone16-mala-16.jpg, iphone16-mala-25.jpg, iphone16-mala-28.jpg.
Sin refinar en iOS: iphone16-buena-37.jpg, iphone16-mala-3.jpg, iphone16-mala-8.jpg, iphone16-mala-9.jpg, iphone16-mala-10.jpg, iphone16-mala-15.jpg, iphone16-mala-16.jpg, iphone16-mala-25.jpg, iphone16-mala-28.jpg.

Refina una plataforma y la otra no:

- iphone16-buena-1.jpg: refina ios · web: 5/5 recortes a revisión, peor esquina ≤ 0.1 mm · ios: 0/5 recortes a revisión, peor esquina 1.4381 mm at box 1 BL
- iphone16-mala-10.jpg: refina web · web: 0/5 recortes a revisión, peor esquina ≤ 0.1 mm · ios: 5/5 recortes a revisión, peor esquina 3.0122 mm at box 1 BL

Refinadas en la web con un casillero sin marca y un borde medido a más de 1.0 mm:

Ninguna.

Casilleros de las fotos refinadas en la web: 692 por sus bordes (box), 63 por la tira (slip), 0 a revisión (cropFlags).
