# Funciones · repositorio independiente

Copia autónoma de `funciones.html` para publicarla en **otra cuenta de GitHub** sin perder
autenticación, Supabase, Cloudinary ni las reglas de seguridad del proyecto principal.

La página sigue usando el **mismo proyecto de Supabase** y la **misma cuenta de Cloudinary**, así que
los datos son los mismos: lo que se edite aquí aparece en el proyecto principal y viceversa.

---

## 1. Contenido

| Archivo | Para qué sirve |
| --- | --- |
| `funciones.html` | La página. Es el único archivo que se sincroniza de vuelta al proyecto principal. |
| `index.html` | Login mínimo (email + contraseña) para este dominio. **No** se sincroniza. |
| `config.js` | URL y `anon key` de Supabase + ajustes de Cloudinary. |
| `supabase.js` | Crea el cliente de Supabase y activa el registro de actividad del personal. |
| `activityTracker.js` | Presencia y cierre de sesión forzado desde `control.html`. |
| `cloudinary.js` | Helpers de entrega y subida de imágenes/videos. |
| `sql/` | Esquema de `avances` y `avances_observations` (solo si usas otro Supabase). |
| `robots.txt` | Evita que los buscadores indexen este panel. |
| `.github/workflows/notify-menutech.yml` | Opcional: avisa al proyecto principal en cada cambio. |

---

## 2. Publicarlo en otra cuenta de GitHub

1. Descarga esta carpeta desde GitHub (**Code → Download ZIP**) y descomprímela.
2. En la otra cuenta crea un repositorio, por ejemplo `funciones`. En el plan gratuito debe ser
   **público** para poder usar GitHub Pages.
3. Sube **el contenido** de la carpeta a la raíz del repositorio (no la carpeta `funciones-standalone`
   dentro de otra carpeta). Deben quedar en la raíz: `index.html`, `funciones.html`, `config.js`,
   `supabase.js`, `activityTracker.js`, `cloudinary.js`, `robots.txt`, `sql/` y `.github/`.
4. `Settings → Pages → Source: Deploy from a branch → main / (root) → Save`.
5. Espera un minuto y abre `https://USUARIO.github.io/funciones/`.
6. Entra con la **misma cuenta de Menutech**. El login comprueba el rol y abre `funciones.html`.

> El login es necesario porque la sesión de Supabase vive en el `localStorage` de cada dominio.
> En `menutech.io` ya tienes sesión; en `USUARIO.github.io` hay que iniciarla una vez. La cuenta,
> los datos y los permisos son exactamente los mismos.

---

## 3. Seguridad: qué se conserva y qué no cambia

- **La seguridad la aplica Supabase, no el dominio.** Las políticas RLS de `avances` y
  `avances_observations` se ejecutan en el servidor con el JWT del usuario. Mover el HTML a otro
  repositorio no cambia ni un permiso.
- La `anon key` de `config.js` es **pública por diseño**; ya viaja en el sitio actual. No permite
  saltarse RLS.
- **Nunca** pongas la `service_role` key (ni `sb_secret_...`) en este repositorio. El workflow de
  sincronización rechaza el archivo si detecta una.
- Solo `ADMIN`, `SUPERADMIN`, `DEVELOPER`, `CS` y `ADMINCS` ven los controles de edición. Un
  `OWNER` es rechazado. La página oculta la UI, y aunque alguien la fuerce, RLS bloquea la escritura.
- La tabla `avances` tiene lectura pública a propósito: el contenido de Funciones es visible sin
  login. Las **observaciones** están en una tabla aparte, legible solo por usuarios autenticados y
  editable solo por los roles privilegiados.
- El `upload preset` de Cloudinary es *unsigned* y público, igual que hoy. Si en el futuro quieres
  restringir subidas, hay que moverlas a una Edge Function con firma; no es necesario para este uso.
- CORS no requiere configuración: la API de Supabase acepta peticiones desde cualquier origen con
  la `anon key`, y Cloudinary acepta subidas unsigned desde cualquier origen.

---

## 4. Cómo se reflejan los cambios en el proyecto principal

El proyecto principal (`MenutechDeveloper/menutechAdminWebsite`) ya incluye el workflow
`.github/workflows/sync-funciones.yml`. Hace esto:

1. Descarga `funciones.html` de este repositorio.
2. Valida que sea HTML, que siga importando `./supabase.js`, que no contenga secretos y que no
   dependa de archivos que no existan en `docs/`.
3. Lo copia a `docs/funciones.html`.
4. Abre (o actualiza) un Pull Request en el proyecto principal.

Al hacer merge del PR, GitHub Pages publica la nueva versión. **Nada se publica sin tu revisión.**

### Configuración (una sola vez)

En el proyecto principal: `Settings → Secrets and variables → Actions → Variables → New repository
variable`

- Nombre: `FUNCIONES_SOURCE_REPO`
- Valor: `USUARIO/funciones` (la cuenta y el repositorio donde publicaste esta carpeta)

Se ejecuta:

- Automáticamente todos los días a las 08:00 UTC.
- Manualmente desde `Actions → Sync funciones.html from external repo → Run workflow`.
- Al instante si configuras el aviso opcional del punto 5.

### Si el repositorio de origen es privado

Crea un *fine-grained token* con permiso **Contents: Read** sobre el repositorio de origen y guárdalo
en el proyecto principal como secreto `FUNCIONES_SOURCE_TOKEN`. Si no existe, se usa la URL pública
`raw.githubusercontent.com`.

---

## 5. Aviso instantáneo (opcional)

El archivo `.github/workflows/notify-menutech.yml` avisa al proyecto principal en cada push a
`funciones.html`. Para activarlo:

1. En la cuenta dueña del proyecto principal crea un *fine-grained token* con permiso
   **Contents: Read and write** sobre `MenutechDeveloper/menutechAdminWebsite`.
2. Guárdalo como secreto `MENUTECH_SYNC_TOKEN` en **este** repositorio.
3. Listo. Si el secreto no existe, el workflow no falla: solo avisa y el proyecto principal recogerá
   el cambio en la sincronización diaria.

> Ese token permite disparar la sincronización, no escribir directamente en `main`. El cambio sigue
> llegando como Pull Request.

---

## 6. Reglas para que la sincronización no rompa nada

- `funciones.html` debe seguir siendo **autocontenido**: nada de nuevos `.js` o `.css` locales. Si
  necesitas uno, el workflow rechazará el cambio (para no publicar una página rota).
- Mantén `import { supabase as sb } from './supabase.js';` y `<script src="./cloudinary.js"></script>`.
- **Este repositorio es la fuente de verdad de `funciones.html`** a partir de ahora. Si algún día
  editas `docs/funciones.html` directamente en el proyecto principal, copia ese archivo aquí también
  o la siguiente sincronización lo revertirá.
- No edites `index.html`, `supabase.js`, `config.js`, `cloudinary.js` ni `activityTracker.js`
  esperando que se sincronicen: son copias locales para que el sitio funcione. Solo se sincroniza
  `funciones.html`.
- El `index.html` de este repositorio es un login, no el dashboard del proyecto principal. No debe
  copiarse al proyecto principal.

---

## 7. SQL (solo si usas otro proyecto de Supabase)

Si esta copia apunta al mismo Supabase del proyecto principal, no hay que ejecutar nada. Si cambias
`config.js` a otro proyecto, ejecuta en su SQL Editor:

1. `sql/add_avances_table.sql`
2. `sql/add_avances_observations_table.sql`

---

## 8. Preguntas rápidas

**¿Puedo usar un dominio propio?** Sí. En `Settings → Pages → Custom domain`. Sigue siendo otro
origen, así que la sesión se inicia una vez en ese dominio.

**¿Se pierde la sesión de menutech.io?** No. Son dos sesiones independientes de la misma cuenta.

**¿La persona del otro repositorio puede ver los datos?** Solo lo que permita RLS: `avances` es
público y las observaciones requieren sesión. Para editar necesita un usuario con rol privilegiado
en el mismo proyecto de Supabase.

**¿Puede romper el proyecto principal?** No directamente: sus cambios llegan como Pull Request y tú
decides si se mezclan. El workflow además valida el archivo antes de proponerlo.
