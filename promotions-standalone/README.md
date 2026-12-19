# Menutech Promotions (standalone)

Copia independiente de `promotions.html` para que un usuario con rol `DEVELOPER` trabaje la interfaz
sin tocar el repositorio principal. Usa el mismo proyecto de Supabase y la misma cuenta de Cloudinary.

## Qué se comparte y qué no

- Se comparte: autenticación, base de datos y Cloudinary. Crear, editar, activar o borrar una
  promoción desde esta página escribe en la base de datos real.
- No se comparte: la interfaz. Los cambios visuales de `promotions.html` viven solo en este
  repositorio hasta que se copien al proyecto principal.
- La sesión se guarda por origen, así que el usuario inicia sesión una vez en este dominio con su
  cuenta existente.

## Menú digital

El menú digital del proyecto principal (`menutechUI.js`) lee las promociones activas de
`menutech_promotions`. Por eso una promoción guardada y activada aquí aparece automáticamente en el
menú. Esta copia no incluye el widget del menú ni el editor del menú: solo la pantalla de
promociones y su vista previa.

## Contenido

- `docs/index.html`: inicio de sesión y control de rol. Solo deja pasar a `DEVELOPER` y después abre
  `promotions.html`.
- `docs/promotions.html`: la página que se puede modificar.
- `docs/config.js`, `supabase.js`, `activityTracker.js`, `cloudinary.js`, `authGuard.js`, `i18n.js`:
  copias exactas del repositorio principal. Si se actualizan allí, basta con reemplazarlas.

## Ejecutar en local

```bash
cd promotions-standalone/docs
python3 -m http.server 8080
```

Abrir `http://localhost:8080/`.

## Publicar

No hay build. En GitHub: Settings → Pages → Deploy from a branch → carpeta `/docs`.
También funciona en cualquier hosting estático (Netlify, Vercel, Cloudflare Pages).

## Acceso

Solo cuentas con rol `DEVELOPER`. Tanto `index.html` como `promotions.html` cierran la sesión y
regresan al login para cualquier otro rol.

## Backend compartido

- Supabase y Cloudinary se configuran en `docs/config.js`.
- La clave `anon` es pública por diseño; las políticas RLS de Supabase protegen los datos.
- Nunca agregar la clave `service_role` ni secretos de Stripe a este repositorio.

## Diferencias con el original

- Comentarios reducidos y reescritos.
- Se eliminó la rama de prueba `?mock=true`.
- Acceso restringido a `DEVELOPER`.
- Los productos del menú se leen de `categories[].dishes` (y de `items` en menús antiguos).
- No se carga `chatbot.js` porque depende de modelos 3D pesados. Se puede volver a agregar.

## Llevar cambios al proyecto principal

Copiar `docs/promotions.html` sobre `docs/promotions.html` del repositorio principal, o trasladar
solo el diff. El esquema de base de datos está en `docs/add_promotions_schema.sql`.
