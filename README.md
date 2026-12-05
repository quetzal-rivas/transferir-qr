# Transferir por QR

Web estática (sin cuentas ni servidor) para pasar archivos entre teléfono y computadora **solo con la cámara**, usando QR animados.

## Cómo se usa

1. Abre la página en los dos dispositivos.
2. (Opcional) Escribe en uno el código de 4 letras que muestra el otro. Si no, el receptor se enlaza con el primer QR que vea.
3. En la computadora toca **Recibir → Abrir cámara**.
4. En el teléfono toca **Enviar**, elige el archivo y **Preparar**. Aparece el QR principal.
5. Sostén el teléfono frente a la cámara. Cuando el receptor lo lee, pita; el teléfono lo oye por el micrófono y empieza a cambiar los QR solo (o toca **Empezar ya**).
6. Al terminar, la computadora vuelve a pitar, el teléfono se detiene y el archivo se descarga.

Funciona en ambos sentidos (la computadora también puede enviar y el teléfono recibir).

## Cómo funciona

- **Código fuente ("fountain")**: el archivo se divide en bloques. Primero se muestra cada bloque una vez y luego combinaciones XOR aleatorias de bloques. El receptor no necesita ver ningún QR en particular: con ~1–3 % más cuadros que bloques reconstruye todo por eliminación gaussiana en GF(2), aunque la cámara se salte la mitad de los cuadros.
- **QR en modo alfanumérico + Base45**: ~97 % de la capacidad del modo binario y compatible con cualquier lector.
- **Lector**: `BarcodeDetector` nativo cuando existe (Android, macOS) o [ZXing-C++ en WebAssembly](https://github.com/Sec-ant/zxing-wasm) en varios workers.
- **Generación** de QR en workers con máscara fija (8× más rápida) para poder animar a 60 fps.
- **Canal de regreso por sonido**: pitido de 1900 Hz = "empieza", 2900 Hz = "terminé".
- Verificación CRC32 al final.

## Velocidad realista

El límite casi nunca es el teléfono: es la **cámara**. Una webcam típica graba a 30 fps, así que no puede leer más de ~30 QR distintos por segundo, y con desenfoque, reflejos y el refresco de pantalla en la práctica lee entre 30 % y 80 % de ellos.

| QR | Cuadros/s útiles | Velocidad |
|---|---|---|
| 600 B | 10–20 | 6–12 KB/s |
| 1200 B | 10–25 | 12–30 KB/s |

En una prueba con cámara simulada perfecta (30 fps) se lograron 32 KB/s. Como referencia: 1 MB ≈ 1 min, 10 MB ≈ 10 min, 100 MB ≈ 1.5 h. Se puede enviar cualquier tamaño mientras quepa en la memoria del navegador, pero para archivos grandes conviene paciencia.

Consejos: brillo al máximo, sin reflejos, 20–40 cm de distancia, el QR llenando el recuadro. Si falla mucho, baja a "Chico" o a 15 fps.

## Desarrollo

Sin compilación: son archivos estáticos. `python3 -m http.server` y abre `http://localhost:8000` (la cámara requiere `localhost` o HTTPS).

Licencias de terceros: `vendor/qrcode.mjs` (MIT, Kazuhiko Arase, modificado), `vendor/zxing` (MIT, zxing-wasm / Apache-2.0 ZXing-C++).
