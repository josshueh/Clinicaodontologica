# OdontoCloud — MVP odontológico

Aplicación web inicial para administrar pacientes, historias clínicas, recetas y odontogramas con varios usuarios por clínica.

## Tecnologías

- HTML, CSS y JavaScript (frontend sin framework).
- Supabase Auth + PostgreSQL + Row Level Security (datos en la nube).
- Supabase Edge Functions para invitaciones y asistencia de redacción.
- OpenAI Responses API con `gpt-6.1-sol` como corrector de estilo opcional.

## Qué incluye

- Inicio de sesión y registro de cuentas.
- Creación de un espacio de trabajo para una clínica/consultorio.
- Directorio de pacientes.
- Historia clínica con anamnesis, antecedentes, alergias, medicamentos actuales, signos vitales, examen, diagnóstico, plan y evolución.
- Odontograma interactivo inicial para dentición permanente con nomenclatura FDI; permite marcar hallazgos por pieza y superficie.
- Recetas con varios medicamentos, indicaciones e impresión desde el navegador.
- Miembros del equipo con roles `owner`, `admin`, `dentist` y `assistant`.
- Invitación por correo mediante una Edge Function.
- Asistencia de IA opcional para corregir estilo. No genera tratamientos ni dosificaciones.

## Ejecutar la demostración

Abre `index.html` con una extensión de servidor local (por ejemplo, Live Server en VS Code). También puedes usar:

```bash
python -m http.server 5500
```

Abre `http://localhost:5500`.

Pulsa **Explorar demostración**. La demostración usa registros ficticios solo en memoria: no se guardan en la nube ni en el navegador. No introduzcas información real de pacientes en modo demostración.

## Conectar Supabase

1. Crea un proyecto en Supabase.
2. En el SQL Editor del proyecto, ejecuta completo el archivo:
   `supabase/migrations/202611050001_initial_schema.sql`
3. En Project Settings → API, copia el Project URL y la **publishable key** (o la anon key heredada). Nunca uses la `service_role` key en el navegador.
4. Abre `config.js` y completa:

```js
window.APP_CONFIG = {
  appName: "OdontoCloud",
  supabaseUrl: "https://TU-PROYECTO.supabase.co",
  supabaseAnonKey: "sb_publishable_TU_CLAVE",
  aiEnabled: true
};
```

5. En Authentication → URL Configuration, configura la URL local y la URL final de tu sitio en Site URL y Redirect URLs.
6. Registra el primer usuario desde la app. Al entrar por primera vez podrá crear el espacio de trabajo de la clínica.
7. Desactiva el registro público después de crear las cuentas que necesites, o aplica un proceso controlado de alta de usuarios desde Supabase Auth. Configura confirmación de correo y políticas de contraseña apropiadas.

### Invitaciones al equipo

La función `admin-invite` valida que quien invita sea `owner` o `admin`, envía la invitación y asocia el nuevo usuario a la clínica.

Con Supabase CLI:

```bash
supabase login
supabase link --project-ref TU_PROJECT_REF
supabase functions deploy admin-invite
```

La variable `SUPABASE_SERVICE_ROLE_KEY` debe estar disponible en el entorno de la Edge Function (Supabase la proporciona como variable reservada en sus proyectos). No añadas esa clave a `config.js`, al frontend ni a Git.

### Asistente de redacción con IA (opcional)

El frontend envía únicamente el texto escrito en el campo de indicaciones generales a la función `ai-rewrite`; la clave de OpenAI permanece como secreto en el servidor.

```bash
supabase secrets set OPENAI_API_KEY=TU_CLAVE_OPENAI
supabase functions deploy ai-rewrite
```

La función usa `gpt-6.1-sol` mediante la Responses API. La API de OpenAI se factura por separado de una suscripción de ChatGPT. Desactiva `aiEnabled` en `config.js` para ocultar la función.

**Privacidad:** no introduzcas nombres, documentos, teléfonos, correos, fechas de nacimiento ni otros identificadores de pacientes en el texto que envíes a la IA. El corrector no debe usarse para decidir diagnósticos, fármacos, concentraciones, dosis, frecuencia, vía ni duración. El odontólogo debe revisar el texto final.

## Publicar

Puedes publicar estos archivos estáticos (`index.html`, `styles.css`, `config.js`, `app.js`) en un hosting HTTPS como Vercel, Netlify o Cloudflare Pages. La base de datos y autenticación siguen en Supabase. Recuerda añadir el dominio de producción a la configuración de URLs de Supabase.

## Estructura de datos en la nube

- `profiles`
- `clinics`
- `clinic_members`
- `patients`
- `clinical_histories`
- `prescriptions`
- `prescription_items`
- `odontogram_entries`

Todas las tablas expuestas tienen RLS habilitado. Los registros llevan `clinic_id`; el acceso se limita a los miembros de esa clínica. Los documentos imprimibles se generan desde los datos almacenados. En este MVP el PDF se imprime o descarga desde el navegador, pero el archivo PDF no se archiva automáticamente como adjunto en Supabase.

## Límites importantes antes de usar con pacientes reales

Esta entrega es un **MVP funcional para pruebas**, no un sistema clínico certificado ni una declaración de cumplimiento normativo. Antes de cargar datos reales se necesita una revisión técnica y jurídica de privacidad, consentimiento, retención, derechos del paciente, trazabilidad/auditoría de accesos, copias de seguridad, recuperación ante incidentes, MFA, permisos finos por rol, disponibilidad, firma profesional y requisitos aplicables en Colombia.

La primera versión comparte los registros de una clínica con todos sus miembros. El rol de asistente está identificado, pero los permisos clínicos todavía no están diferenciados en la interfaz; antes de producción deben limitarse de acuerdo con las funciones reales del personal.

La app no sustituye la historia clínica oficial ni el criterio del odontólogo. Revisa todos los datos, diagnósticos, tratamientos y recetas antes de firmar o entregar documentos.
