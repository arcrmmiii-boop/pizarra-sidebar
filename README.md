# Pizarra Sidebar (iPad + Mac)

Barra lateral del sistema para **macOS** sincronizada en tiempo real con tu **iPad (Apple Pencil)** sobre tu red local, con latencia casi nula y trazos suaves sensibles a la presión.

## Qué incluye

- **Barra lateral flotante en macOS:** acoplada al borde derecho o izquierdo de tu pantalla, siempre visible sobre tus ventanas y en todos los escritorios (*Spaces*), con opción de plegarla a una pestaña lateral o mostrarla/ocultarla con `⌘ + ⇧ + P`.
- **Menú en la barra superior de macOS:** cambia de lado, fija o desfija la ventana, abre el QR o cierra la app sin ocupar espacio en el Dock.
- **Conexión instantánea por QR:** al abrir la app aparece un código QR que escaneas con la cámara del iPad (Wi-Fi local o cable USB vía `.local`).
- **Lienzo optimizado para Apple Pencil:**
  - Detección automática del Apple Pencil con **rechazo de palma** (ignora tu mano apoyada).
  - Sensibilidad a presión y muestreo de alta frecuencia (`getCoalescedEvents`).
  - Desplazamiento vertical con **2 dedos** (o barra lateral derecha) sincronizado con la Mac.
  - Lápiz, destacador, borrador, colores (con tinta automática blanco/negro), grosores, deshacer/rehacer y múltiples páginas.
- **Aspectos de la barra lateral:** Oscuro, Claro y **Vidrio translúcido**, más fondos de hoja (puntos, líneas, cuadrícula o liso).
- **Copiar como PNG:** un clic copia tus trazos recortados en alta resolución (Retina) directo al portapapeles de la Mac para pegarlos en Slack, Notion, Keynote o Mail.

---

## Cómo usarla en tu Mac e iPad

### 1. Instalar y abrir en la Mac
Necesitas [Node.js](https://nodejs.org/) (v18 o superior) instalado en tu Mac:

```bash
cd pizarra-sidebar
npm install
npm start
```

La barra lateral aparecerá acoplada en el borde derecho de tu pantalla con el código QR listo.

*(Si macOS te pregunta si deseas permitir conexiones entrantes de red para Electron/Node, haz clic en **Permitir** para que el iPad pueda conectarse).*

### 2. Conectar el iPad
1. Asegúrate de que el **iPad y la Mac estén en el mismo Wi-Fi** (o conectados por cable USB).
2. Apunta la **cámara del iPad** al código QR de la barra lateral y abre el enlace en Safari.
3. *(Opcional recomendado)* En Safari del iPad toca **Compartir → Agregar a pantalla de inicio** para abrirla a pantalla completa como si fuera una app nativa.
4. Empieza a escribir con el **Apple Pencil** — los trazos aparecerán en vivo en tu Mac.

---

## Atajos y tips

- `⌘ + ⇧ + P`: mostrar u ocultar la barra lateral desde cualquier aplicación.
- **2 dedos arriba/abajo** en el iPad: desplazar la hoja hacia abajo (la barra lateral en la Mac te sigue automáticamente).
- **Empaquetar como app `.dmg` de macOS** (opcional):
  ```bash
  npm run build:mac
  ```
  Esto generará el instalador de macOS en la carpeta `dist/`.
