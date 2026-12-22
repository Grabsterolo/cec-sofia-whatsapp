# cec-sofia-whatsapp

Cloudflare Worker que conecta a **Sofía** (agente de IA del Centro Europeo de
Cirugía, definido en Supabase) con **WhatsApp** a través de **Zenvia
Conversion** (el producto antes conocido como Sirena).

Repo de referencia para el patrón de RAG + prompt caching:
[Grabsterolo/cecmarketing](https://github.com/Grabsterolo/cecmarketing),
en particular `functions/api/chat.js`.

## 🚨 ESTE WORKER NO SE DESPLIEGA DESDE GIT (confirmado 2026-08-27)

**Un `git push` NO publica nada.** Hay que correr, desde este repo:

```bash
npx wrangler deploy
```

El 2026-08-27 dos commits (`afa1f0e` y `86d7e4c`) llevaban horas subidos sin
estar vivos, y se le reportaron al usuario como desplegados. Se detectó
llamando a `/stats/conversion` y viendo que no traía los campos nuevos.

**Para verificar qué versión corre en producción**, no mirar `git log`:
llamar a un endpoint y comprobar si devuelve lo que el código dice. El
Worker vivo puede estar meses atrás del repo.

Se puede automatizar conectando el repo en Cloudflare → el Worker →
Settings → Builds. **No se hizo a propósito:** dejaría pasar a producción
sin revisión, y acá corre la conversación real con pacientes.

El dashboard (`cecmarketing`) sí despliega solo con cada push — no confundir
un repo con el otro.

## ⚠️ Estado: EN PRODUCCIÓN — desplegado y con el webhook registrado

Fue "listo para revisión, no desplegado" hasta el 2026-08-19. Ya no —
Sofía está en vivo contestando WhatsApp/Facebook real del CEC desde ese
día. Si estás leyendo esto en una sesión nueva de Claude Code: **antes de
tocar nada**, corré `git log --oneline -20` y `git fetch origin` — este
repo tuvo más de 15 commits y ~15 deploys en un solo día (2026-08-19 a
2026-08-20), varios de otra sesión de Claude Code trabajando en paralelo.
Lee las secciones 5g a 5p antes de asumir que un bug ya reportado sigue
sin arreglar — es muy probable que ya lo esté, y que el hueco real sea
otro relacionado.

Deploy: `npm run deploy` (= `wrangler deploy`) desde este directorio,
autenticado con la cuenta de Cloudflare de JP (`jpgamboa1309@gmail.com`).

---

## 1. Lo que se descubrió sobre la API real de Zenvia Conversion

Esta sección documenta la exploración en vivo hecha con la API key nueva
(permisos: Webhooks, Read + Write Endpoints, Mensajes Conversacionales,
Actuar en nombre de un usuario — usuario "WhatsApp Bot" al momento de la
exploración inicial). Todas las llamadas de exploración fueron **GET** (de
solo lectura); no se modificó ni se envió ningún mensaje real a través de la
cuenta de producción del CEC durante esta investigación.

> **Cambio de identidad (2026-07-30):** el "Actuar como" de la integración
> se cambió en Zenvia de "WhatsApp Bot" a un asesor real llamado
> **"Sofia CEC"** (`6a65946e85b682f18c9d3dd7`). El código usa ese ID
> (constante `SOFIA_AGENT_ID` en `src/index.js`); los ejemplos de esta
> sección que mencionan "WhatsApp Bot" con el ID viejo
> (`624353d6ed44c7429615e36e`) documentan cómo se descubrió el mecanismo, no
> el estado actual — la forma de la API no cambió, solo qué agente es.

### 1.1 Producto y dominio

- El producto es efectivamente **Sirena**, adquirido por **Zenvia** y
  renombrado **"Zenvia Conversion"**.
- Los dominios históricos (`api.getsirena.com`, `api.sirena.app`,
  `help.sirena.app`) **ya no resuelven** (NXDOMAIN confirmado con dos
  resolvers DNS-over-HTTPS independientes: Cloudflare `1.1.1.1` y Google
  `8.8.8.8`). No es un problema de red local — el dominio fue dado de baja.
- **El dominio vigente es `https://conversion.zenvia.com`.** Confirmado en
  vivo:
  - `GET https://conversion.zenvia.com/v1/notifications/topics?api-key=...` → `200`
  - `GET https://conversion.zenvia.com/swagger.json` → `200`, devuelve el
    spec OpenAPI 3 completo y actual (`info.version: "1.10.0"`,
    `info.title: "Zenvia Conversion API"`).
  - El propio spec trae `servers: [{ "url": "/v1" }]`, es decir, base real
    **`https://conversion.zenvia.com/v1`**. (El campo legado `host` dentro
    del spec todavía dice `api.getsirena.com` — es metadata vieja que no
    refleja el dominio servido; no usarlo.)

> Si en el futuro esto vuelve a cambiar, `https://conversion.zenvia.com/swagger.json`
> es la fuente de verdad — bajarlo y revisar `paths` de nuevo.

### 1.2 Autenticación

API key como query string param `api-key` en cada request:

```
GET https://conversion.zenvia.com/v1/prospect/{prospectId}?api-key=YOUR_API_KEY
```

(También existe un esquema `PrivateToken` vía header `X-API-Token`, no usado aquí.)

### 1.3 `GET /notifications/topics` (resultado real)

```json
[
  { "name": "prospects", "description": "To get notified of changes on one of your prospects, or when a new prospect is created." },
  { "name": "interactions", "description": "Events related to existing or new interactions are notified in this topic" },
  { "name": "quotes", "description": "Events related to existing or new quotes are notified in this topic" },
  { "name": "agents", "description": "Events related to agents" }
]
```

Para este bot nos interesa el topic **`interactions`**.

### 1.4 Endpoint para enviar un mensaje de respuesta

```
POST /prospect/{prospectId}/messaging/{channel}?api-key=...
Content-Type: application/json

{ "content": "texto del mensaje" }
```

- `operationId: sendMessage`, tag "Conversational Messaging", scope
  `messages:conversational` (ya habilitado en la key).
- `{channel}` = `"whatsapp"` (confirmado con `GET /messaging/channels`, que
  devuelve el canal de WhatsApp del CEC con `channelId: "50689768814"` — ese
  es el número de WhatsApp del CEC, no un valor a mandar en la URL).
- Solo funciona si el prospect tiene conversación abierta o escribió por
  WhatsApp en las últimas 24h (ventana estándar de WhatsApp Business).
- Hermanos que **no** se usan aquí pero existen: `.../messaging/{channel}/notification`
  (mensaje transaccional con template pre-aprobado) y `.../messaging/{channel}/send-file`.

### 1.5 Endpoint para reasignar a un agente humano

Hay dos variantes de transferencia:

```
POST /prospect/{prospectId}/transfer?api-key=...
{ "group": "<groupId>" }              // transferir a un grupo, scope prospects:read
```

```
POST /prospect/{prospectId}/as-user/transfer?api-key=...
{ "user": "<agentId>" }               // transferir a un usuario/agente puntual
```

Usamos la segunda: `as-user/transfer`, `operationId: transferProspectAsUser`,
scope `integration:act-as-user` — **este es exactamente el permiso "Actuar en
nombre de un usuario"** que ya está habilitado en la key, configurado sobre
el usuario "WhatsApp Bot". Confirmado en vivo con `GET /integration`:

```json
{ "...", "providerKey": "...integration:act-as-user", "user": "624353d6ed44c7429615e36e" }
```

`624353d6ed44c7429615e36e` es el agente "WhatsApp Bot 🤖" — coincide con lo
que describiste. Si la key no tuviera usuario configurado, este endpoint
devuelve `409`.

### 1.5b Notas internas al escalar — confirmado en vivo, implementado

```
POST /prospect/{prospectId}/interactions
{ "type": "note", "content": "texto de la nota" }
```

(`operationId: createInteractionByProspectId`, body `NewEvent` → una de sus
variantes es `NewNoteEvent: { type: "note", content: string }`.)

**Funciona.** El intento inicial contra un `prospectId` inventado daba un
`404` con cuerpo vacío — distinto a la forma de 404 (JSON con mensaje) del
resto de endpoints — lo cual generaba dudas razonables. Con autorización
explícita del usuario se creó un prospect de prueba real y desechable
(`POST /lead/retail`, nombre "Test Borrar / Cec-sofia-whatsapp", sin
teléfono, solo email inválido de prueba) y se repitió la prueba contra su
`prospectId` real:

```
POST /prospect/6a65925a.../interactions
{ "type": "note", "content": "prueba" }

→ 200 OK
[{
  "id": "6a65926244a7bb9e01d1716e",
  "status": "created",
  "output": { "comment": "prueba" },
  "via": "other"
}]
```

Es decir: el `404` anterior era específicamente por el `prospectId` falso
(el servidor valida su formato/existencia de forma distinta a los otros
endpoints antes de llegar al error estándar), no porque la ruta no exista.
Con un prospect real responde `200`, crea una interacción nueva, y el texto
de la nota queda en `output.comment` (no en `output.note.content` — el
campo de salida no refleja 1:1 el nombre del campo de entrada).

**Implementado.** `addEscalationNote()` en `src/index.js` llama a este
endpoint justo antes de transferir, con `escalation_reason` + los últimos 2
mensajes de la conversación (paciente y Sofía) como contexto. Probado
end-to-end contra el mismo prospect de prueba forzando una escalación real
(síntomas de emergencia post-operatoria): la nota quedó registrada con el
motivo y la transcripción, y la transferencia posterior a un agente humano
(Adrian Ureña) también se confirmó — el prospect pasó de `status: unclaimed`
a `status: followUp` con `agent` asignado. El prospect de prueba se borró
(`DELETE /prospect/{id}`) al terminar.

### 1.6 Descubrir a quién transferir

- `GET /agents?group=<groupId>` y `GET /as-user/transfer` devuelven la lista
  de agentes disponibles para transferir. En vivo, para el grupo
  "Centro Europeo de Cirugia" (`620bdb7ddc95c70003482762`):

  | Nombre | id |
  |---|---|
  | Adrian Ureña | `65fdf6b1d40c421938223798` |
  | Angie Barboza | `6244ca9a8dcc736594aa3f28` |
  | Ingrid Calderón | `6447ff23812154a143050118` |
  | Jordan Murillo | `620bdb7ddc95c7000348276c` |
  | WhatsApp Bot 🤖 (viejo, ya no se usa) | `624353d6ed44c7429615e36e` |
  | Sofia CEC (identidad actual de la IA, no usar como destino de escalación) | `6a65946e85b682f18c9d3dd7` |

- `GET /group/{groupId}/agents/online` existe y devuelve quién está
  conectado ahora mismo (`{"agents":[...], "officeHours": true}`) —
  **ya no se usa**. La escalación dejó de elegir un agente humano
  específico (ver 1.5c) y ahora transfiere directo al grupo, así que
  `pickAgentForEscalation()` se eliminó del código.

### 1.5c Escalación al grupo, no a un agente específico

Al escalar, el Worker ya no elige un agente humano puntual — transfiere el
prospect al grupo completo con `POST /prospect/{prospectId}/transfer`
(`{ "group": "620bdb7ddc95c70003482762" }`, scope `prospects:read`,
confirmado contra el `swagger.json` real). Cualquiera del equipo que esté
disponible lo puede tomar desde el pool del grupo — ya no hace falta la
lógica de "elegir quién está online" que existía antes.

### 1.5f Vuelta a asignación puntual — round-robin entre los 4 asesores (reemplaza 1.5c)

El escalar al grupo completo (1.5c) hacía que las conversaciones se
amontonaran de forma pareja en el pool compartido, sin repartirse. JP pidió
que Zenvia distribuya el trabajo asignando cada escalación a un asesor
específico, rotando entre los 4 en orden fijo.

`transferProspectToGroup()` se eliminó; ahora `transferToNextAgentInPool()`
llama a `transferProspectToAgent()` (`as-user/transfer`, la misma que ya se
usaba para que Sofía se auto-asignara) con el siguiente `agentId` de
`HUMAN_AGENTS` en orden: Adrian → Angie → Ingrid → Jordan → Adrian → ...

El turno se guarda en `sofia_config.escalation_round_robin_index` (columna
nueva, entero que solo crece — el agente es `index % 4`, así que no hay que
manejar el "dar la vuelta" como caso especial). Es un read-then-write
simple contra Supabase, no atómico: si dos escalaciones llegaran en el
mismo instante exacto podrían leer el mismo índice y caer en el mismo
asesor. Aceptado a propósito — las escalaciones son poco frecuentes, así
que el riesgo real de que eso pase es bajísimo, y el costo de un turno
salteado ocasional es bajo.

**Verificación:** con `wrangler dev --remote` + una ruta de debug temporal,
6 llamadas seguidas a `pickNextPoolAgent()` devolvieron exactamente
`Adrian, Angie, Ingrid, Jordan, Adrian, Angie` (confirmado el orden
correcto y el wraparound), y `escalation_round_robin_index` en Supabase
subió de 0 a 6. Después, una llamada a `transferToNextAgentInPool()` con
un `prospectId` falso disparó `transferProspectToAgent()` de verdad contra
Zenvia (confirmado en el log: `transferProspectToAgent failed 404` — el
404 esperado para un prospecto falso, no un error de scope/auth).

### 1.5d Investigación — ¿marcar "no leído" y/o etiquetas? (solo lectura del spec, nada implementado)

Investigación puntual pedida para evaluar dos ideas antes de decidir si se
integran. **Nada de esto está en el código todavía.**

#### ¿"No leído" al transferir? — no existe, no hay nada parecido

Búsqueda exhaustiva en el `swagger.json` real por `unread`, `read`, `seen`,
`viewed`, `pending`, `flag` en nombres de campo y descripciones. **No existe
ningún campo, endpoint o mecanismo para marcar un prospect/interaction como
"no leído" o "pendiente de revisar".** El único uso de "read" en todo el
spec es el scope `prospects:read` y el status `"read"` dentro del enum de
estado de **entrega** de un mensaje de WhatsApp
(`pending, sent, received, read, failed, deleted` — eso es si el paciente
leyó el mensaje, no si el agente humano revisó la conversación).

Dos mecanismos **adyacentes** que sí existen y podrían servir como
alternativa, sin ser lo mismo que lo pedido:

1. **`ProspectStatus`** (`unclaimed | new | followUp | processing |
   archived`, ver `Prospect.status` en el spec) — cambia solo con las
   transferencias/reclamos que ya hacemos. Confirmado en vivo en la prueba
   de la ronda anterior: al transferir a un agente humano, el prospect pasó
   de `unclaimed` a `followUp` con `agent` asignado. Es plausible que esto
   ya sea lo que hace que la conversación se vea "pendiente" en el panel de
   Zenvia — no confirmado visualmente, habría que revisar el panel.
2. **`POST /apps/notifications`** (`operationId: sendNotification`, scope
   `notifications`) — manda una notificación push real al panel/app de
   Zenvia, dirigida a un usuario puntual o a un rol (`owner | agent |
   admin`), en Android/iOS/desktop:
   ```
   POST /apps/notifications?api-key=...
   {
     "type": "string (libre)",
     "target": { "user": ["<agentId>", ...] } // o { "role": ["agent"] }
     "platforms": { "android": {...}, "ios": {...}, "desktop": {...} }
   }
   ```
   El spec deja `android`/`ios`/`desktop` como objetos completamente
   abiertos, sin propiedades documentadas — no hay forma de confirmar el
   formato exacto del contenido solo leyendo el spec.

   **⚠️ Probado en vivo (con autorización explícita, `target.user` con un
   ObjectId inexistente — mismo truco que con los prospects de prueba, no
   le llegó nada a nadie real) y actualmente no funciona, sin importar el
   payload:**
   ```
   400 { "code": "UNEXPECTED_ERROR", "message": "This app does not have the
   permissions to send notifications", "summary": "ValidationError" }
   ```
   Esto **no es un error de formato** — es un permiso a nivel de la
   integración/app en Zenvia, distinto del scope `notifications` de la API
   key (que es el que usa la suscripción a webhooks, una función totalmente
   distinta que coincide de nombre por casualidad). Para que esto funcione
   de verdad, la integración del CEC necesitaría estar registrada como
   "Custom App" con permiso de notificaciones desde el panel de Zenvia —
   eso no se puede hacer por API, es una acción manual del lado de Zenvia.
   Mientras tanto, cualquier llamada a este endpoint va a fallar siempre
   con el mismo 400, así que si se integra debe ser estrictamente
   best-effort (ver 1.5e).

#### ¿Etiquetas/tags sobre un prospect? — sí existe, y sí es de escritura

```
POST /prospect/{prospectId}/as-user/label?api-key=...
{ "label": "<key de una etiqueta existente>" }

→ 200, devuelve el Prospect actualizado
```

- `operationId: labelProspect`, scope `integration:act-as-user` (ya
  habilitado en la key, mismo scope que usamos para reclamar/transferir).
- El valor de `label` no es texto libre — tiene que ser el `key` de una
  etiqueta ya configurada en la cuenta. Para verla:
  ```
  GET /as-user/labels?api-key=...
  → [{ "key": "cold", "name": "Frío" }, { "key": "hot", "name": "Caliente" }, ...]
  ```
  Se confirmó en vivo (llamada de solo lectura, sin tocar ningún prospect)
  — la cuenta del CEC tiene **77 etiquetas configuradas**, casi todas de
  interés/procedimiento para marketing y seguimiento comercial. **No hay
  ninguna etiqueta existente con semántica de "pendiente de revisar" o
  similar** — si se quisiera usar esto para eso, habría que pedirle al
  equipo que cree una etiqueta nueva (ej. "Revisar — Sofía") desde el panel
  de Zenvia, porque las etiquetas no se crean por API, solo se **aplican**
  las que ya existen (no se encontró un `POST` para crear/gestionar
  etiquetas, solo `GET /as-user/labels` para listarlas y `POST .../label`
  para aplicar una a un prospect puntual).

  <details>
  <summary>Lista completa de las 77 etiquetas (key → nombre), capturada 2026-07-26</summary>

  | key | nombre |
  |---|---|
  | cold | Frío |
  | warm | Tibio |
  | hot | Caliente |
  | bodytite | Bodytite |
  | morpheus | Morpheus |
  | valoracionSenosDrChacon | Valoración Senos (Dr. Chacon) |
  | valoracionSenosDrSolis | Valoración Senos (Dr. Solis) |
  | valoracionCorporal | Valoración Corporal |
  | toxinaBotulinica | Toxina Botulínica |
  | valoracionRinoplastia | Valoración Rinoplastia |
  | radiesse | Radiesse |
  | valoracionDraMilenaJimenez | Valoración Dras |
  | carboxiterapia | Carboxiterapia |
  | oxyGeneo | OxyGeneo |
  | masajePostCirugia | Masaje Post Cirugía |
  | bodyFx | Body FX |
  | depilacion | Depilación |
  | controlDrSolis | Control Dr. Solis |
  | controlDrChacon | Control Dr. Chacon |
  | peelingFacial | Peeling Facial |
  | otoplastia | Otoplastia |
  | precio | Precio |
  | valoracionFacialDrChacon | Valoracion lifting |
  | redensity1 | Redensity 1 |
  | redensity2 | Redensity 2 |
  | valoracionDrJeffrySolis | Valoracion Dr. Jeffry Solis |
  | valoracionDeSenos | Valoracion de Senos |
  | rellenos | Rellenos |
  | cosmelan | Cosmelan |
  | accutite | Accutite |
  | mesoxeomin | Mesoxeomin |
  | facetite | Facetite |
  | correo | Correo |
  | valoracionConEsteticista | Valoracion con Esteticista |
  | tratamientosFaciales | Tratamientos Faciales |
  | formaV | Forma V |
  | dermatologia | Dermatología |
  | drHerrera | Dr. Herrera |
  | trilipo | Trilipo |
  | trifraccional | Trifraccional |
  | mesoterapia | Mesoterapia |
  | co2 | Co2 |
  | voluderm | Voluderm |
  | pinkIntimate | Pink Intimate |
  | enzimas | Enzimas |
  | datosIncorrectos | Datos Incorrectos |
  | plasmage | Plasmage |
  | dermamelan | Dermamelan |
  | presoterapia | Presoterapia |
  | blefaroplastia | Blefaroplastia |
  | controlDrHerrera | Control Dr. Herrera |
  | controlDrJeffrySolis | Control Dr. Jeffry Solis |
  | nutricion | Nutrición |
  | mia | MIA |
  | laserPicoSegundo | Láser pico segundo |
  | hydrafacial | Hydrafacial |
  | plasmaRicoEnPlaquetas | Plasma rico en plaquetas |
  | radiofrecuenciaFacial | Radiofrecuencia facial |
  | dermapen | Dermapen |
  | controlPostCosmelan | Control post cosmelan |
  | controlDraMonge | Control Dra Monge |
  | lobuloplastia | Lobuloplastia |
  | ultrasonido | Ultrasonido |
  | best | BEST |
  | labioplastia | Labioplastia |
  | infoGeneral | Info general |
  | lipomas | Lipomas |
  | nutricionista | Nutricionista |
  | harmony | Harmonyca |
  | celluma | Celluma |
  | nctf | NCTF |
  | liftera | Liftera |
  | exosomas | Exosomas |
  | sueroterapia | Sueroterapia |
  | peptidos | Péptidos |
  | ultherapy | Ultherapy |
  | naturalLift | Natural lift |

  Esta lista puede cambiar con el tiempo (el equipo la administra desde el
  panel de Zenvia) — el Worker **no** usa esta tabla estática, siempre
  llama a `GET /as-user/labels` en vivo antes de clasificar (ver 1.5e), así
  que queda automáticamente al día.
  </details>

Modelos legacy `Category`/`CategoriesByIndustry` (del client PHP viejo,
ver sección 1 más arriba): en el spec actual solo sobrevive `Category`
(`Prospect.category`, un string de solo lectura sobre el prospect —
"unique name identifier of the prospect category", ligado a la creación
del lead vía `POST /lead/*`, no algo que se pueda cambiar después vía API
sobre un prospect existente) y `GET /leads/categories` (categorías
disponibles para creación de leads, no para etiquetar prospects ya
existentes). `CategoriesByIndustry` ya no aparece en el spec actual.

### 1.5e Agilidad para asesores al escalar — implementado

Cuando `escalated` es `true` (por `[ESCALAR]` de Sofía o por el límite de
10 mensajes), **antes de transferir al siguiente asesor del pool** (ver
1.5f), `runEscalationAgility()` en
`src/index.js` corre tres pasos, todos **best-effort** — ninguno puede
bloquear ni retrasar lo importante (responder al paciente, transferir):

1. **Clasificación con Haiku** (`claude-haiku-4-5`, no Sonnet — es
   clasificación simple, no conversación): le pasa el historial completo
   de la conversación y la lista de etiquetas reales (`GET
   /as-user/labels` en vivo, no la tabla estática de arriba) y le pide un
   JSON con `label` (el `key` exacto de una etiqueta, o `null`),
   `procedure_interest` (resumen corto) y `sentiment`
   (`positivo`/`neutral`/`negativo`). El `label` que devuelva se valida
   contra la lista real antes de usarlo — si Haiku inventa un key que no
   existe, se trata como `null`.
2. Si `label` no es `null`: `POST /prospect/{id}/as-user/label` con esa
   key (confirmado funcional, ver 1.5d).
3. `POST /apps/notifications` (ver 1.5d) — **actualmente siempre falla**
   con 400 por el permiso de "Custom App" no habilitado en Zenvia. Se deja
   la llamada igual porque es best-effort y no cuesta nada que falle; va a
   empezar a funcionar sola en cuanto se habilite el permiso del lado de
   Zenvia, sin tocar código.

`procedure_interest` y `sentiment` que devuelve Haiku se guardan en
`sofia_conversations` en el mismo `upsert` final, junto con `escalated` y
`escalation_reason`.

**Bug encontrado y arreglado durante las pruebas:** Haiku a veces envuelve
el JSON en un fence de markdown (` ```json ... ``` `) pese a que el prompt
le pide no hacerlo — `classifyEscalationWithHaiku()` le quita el fence
antes de parsear.

**Bug real detectado en producción y corregido (2026-07-27):** un lead que
llegó por un anuncio de Meta sobre Radiesse escaló con
`procedure_interest: "Ultherapy"` — Sofía había mencionado Radiesse,
Morpheus8 y Ultherapy como opciones durante la conversación, y el
clasificador agarró una sin relación clara con el interés real de origen
del paciente. Fix: el prompt ahora separa explícitamente el **primer
mensaje del paciente** en la conversación (la señal más confiable de
interés de origen, y donde suele aparecer contexto de anuncio si Zenvia lo
adjunta, ej. "Source: Meta - ID:...") del resto del historial, y el system
prompt agrega una regla de priorización explícita: usar lo que el paciente
pidió originalmente, nunca una opción que Sofía solo haya mencionado entre
varias sin que el paciente la confirmara — y preferir una etiqueta más
general (o `null`) antes que adivinar. Reproducido y confirmado en una
prueba con una conversación sembrada (primer mensaje sobre Radiesse desde
un anuncio, Sofía ofreciendo Radiesse/Morpheus8/Ultherapy sin que el
paciente confirmara ninguna, escalación por solicitud de agendar):
`procedure_interest` quedó como `"Radiesse, contorno facial"` — el interés
real de origen, no una de las opciones mencionadas de pasada.

Probado con `wrangler dev --remote` + `prospectId` falso, forzando ambos
caminos de escalación (por `[ESCALAR]` y por límite de mensajes): en
ambos, el flujo llegó completo hasta `transferProspectToGroup` pese a que
etiquetado y notificación fallaron con 404/400 esperados (ID falso /
permiso no habilitado), y Haiku devolvió clasificaciones sensatas
(ej. `sentiment: "negativo"` para un mensaje de emergencia post-operatoria,
`procedure_interest: "Botox"` para una pregunta sobre Botox) que quedaron
guardadas correctamente en Supabase.

### 1.7 Forma del payload del webhook (⚠️ no confirmada al 100%)

Zenvia **no publica** el schema del payload que empuja a la `callback_url`
(el spec OpenAPI solo documenta la API que tú llamás, no lo que ellos te
mandan). Lo que sí pudimos confirmar en vivo es la forma del recurso
`Interaction` que la API expone (via `GET /prospect/{id}/interactions`), que
es casi con certeza la misma forma que se empuja para el topic
`interactions`, dado que ambos usan el mismo modelo `Interaction` en el spec:

```json
{
  "id": "6a658060c930190705a333a6",
  "createdAt": "2026-07-26T03:34:56.694Z",
  "status": "created",
  "prospectId": "6a6580609c84c803a923289e",
  "agentId": "624353d6ed44c7429615e36e",
  "agent": { "id": "...", "firstName": "WhatsApp", "lastName": "Bot 🤖", ... },
  "via": "whatsApp",
  "output": {
    "message": {
      "via": "whatsApp",
      "body": "Hola. ¿Puedo obtener más información sobre esto?",
      "content": "Hola. ¿Puedo obtener más información sobre esto?",
      "performer": "integration",
      "sender": "+50683326684",
      "recipient": "50689768814",
      "delivered": false
    }
  }
}
```

`performer: "integration"` = mensaje entrante del paciente.
`performer: "agent"` = saliente (nuestro propio bot u otro agente) — **nunca
hay que responderle a esto**, o se genera un loop.

Lo que **no sabemos con certeza** es el sobre (envelope) con el que Zenvia
empaqueta este objeto al hacer el POST al webhook: puede venir como el
objeto crudo, como `{ "topic": "interactions", "data": {...} }`, como un
array, etc. Por eso `extractInboundMessages()` en `src/index.js` es
deliberadamente tolerante: acepta objeto suelto, array, o envuelto en
`data`/`interaction`, y filtra por `output.message.performer === "integration"`
y `via === "whatsApp"` en cualquier caso.

**Antes de dar esto por bueno en producción:** cuando registres la
suscripción (paso 3 más abajo) y llegue el primer mensaje real, revisa
`wrangler tail` — si `extractInboundMessages` no encuentra nada, el
`console.error`/log de la request cruda te va a decir exactamente qué forma
tiene el sobre real, y hay que ajustar esa función (no el resto del Worker).

### 1.8 Bug crítico en producción — Sofía se reasignaba conversaciones ya tomadas por un humano (corregido)

**Síntoma real:** un prospecto ("Anita 🌸", `prospectId`
`6a65117e44a7bb9e01ac3e40`) ya había sido tomado por Jordan Murillo, y Sofía
se lo reasignó a sí misma y le siguió respondiendo al paciente.

**Causa raíz:** la lógica de "conversación nueva/reabierta" (agregada en 1.6,
sección "reset on new interaction") comparaba `interactionId !==
conversationState.lastInteractionId` para decidir si aplicar los dos gates de
seguridad (humano ya asignado, conversación ya escalada) o saltárselos por
tratarse de terreno "fresco". La premisa era que Zenvia reutiliza un mismo
`Interaction.id` por hilo de conversación y solo emite uno nuevo al reabrir un
hilo cerrado. Esa premisa era falsa: confirmado en vivo (ver 1.7,
`GET /prospect/{id}/interactions`), Zenvia emite un `Interaction.id` distinto
**por cada mensaje individual**, no por hilo. Eso hacía que
`isNewConversation` fuera casi siempre `true`, lo cual:

- Saltaba el gate de "ya lo tiene un humano" en casi todos los mensajes.
- Saltaba el gate de "ya está escalada" en casi todos los mensajes.
- Rompía el límite de 10 mensajes: `resetCounters: isNewConversation` casi
  siempre `true` significaba que `message_count` nunca acumulaba más de 1.

**Fix aplicado:** se eliminó por completo `isNewConversation` /
`resetCounters` / `effectiveMessageCount`. Los dos gates de seguridad y la
acumulación de `message_count` ahora son incondicionales en cada mensaje —
ya no dependen de comparar `Interaction.id` para nada.

**Trade-off aceptado explícitamente:** una vez que `escalated = true` para un
`phone_hash`, Sofía ya no vuelve a responderle automáticamente a ese
paciente, incluso si genuinamente reabre la conversación semanas después —
no existe hoy una señal confiable de Zenvia para distinguir "mismo hilo
abierto, mensaje nuevo" de "hilo genuinamente reabierto". Se prefirió este
silencio-por-defecto sobre el riesgo de repetir el incidente de
Sofía-reemplazando-a-un-humano. Para reactivar a Sofía en una conversación
puntual hay que limpiar manualmente `escalated = false` en
`sofia_conversations` (Supabase).

**Verificación:** probado con `wrangler dev --remote` + `prospectId` falso,
simulando (a) primer mensaje entrante con `agentId` de un humano real ya
asignado → confirmado que el Worker no responde ni reclama; (b) un segundo
mensaje del mismo prospecto/teléfono con un `interactionId` **distinto**
(reproduciendo exactamente el disparador del bug real) → también bloqueado
correctamente, cero filas escritas en Supabase; (c) flujo normal sin
`agentId` asignado → sigue funcionando sin cambios.

### 1.9 Resuelto el trade-off de 1.8 — Sofía vuelve a responder cuando Zenvia marca la conversación como "closed"

El fix de 1.8 dejó un trade-off aceptado a la fuerza: una vez `escalated =
true` para un `phone_hash`, Sofía nunca volvía a responder, sin importar si
el asesor humano ya había resuelto y cerrado el caso. En la práctica esto se
notó como "Sofía dejó de responder" en conversaciones que en realidad ya
estaban resueltas del lado humano.

**La señal que faltaba:** el objeto `prospect` de Zenvia (`GET
/prospect/{id}`) trae un campo `status` con 4 valores reales documentados por
Zenvia — `new`, `processing`, `followUp`, `closed` — que solo cambia cuando
alguien realmente cierra la conversación. A diferencia de `Interaction.id`
(que cambia en cada mensaje individual, ver 1.7/1.8), `status` es estable
mientras la conversación sigue abierta.

**Fix:** cuando `conversationState.escalated` es `true`, en vez de detenerse
siempre, ahora se consulta `getProspectStatus()` (`GET /prospect/{id}`):
- Si `status !== "closed"` (o falla la consulta) → se mantiene el
  comportamiento de 1.8: silencio total, sin tocar nada.
- Si `status === "closed"` → se trata como una conversación nueva: se
  resetea `escalated = false` y `message_count = 0` (vía el parámetro
  `resetCounters` en `upsertConversation`, reintroducido pero ahora atado a
  una señal confiable en vez del `Interaction.id`) y Sofía responde
  normalmente.

Importante: esto **no toca** el gate de "humano ya asignado" (1.8) — ese
sigue siendo incondicional y se evalúa antes que nada, sin importar el
`status` del prospecto.

**Verificación:** probado con `wrangler dev --remote` + `prospectId` falso y
tres conversaciones pre-cargadas en Supabase con `escalated = true`: (a)
`status` no-cerrado (lookup a un ID falso → 404 → `null`) → se mantuvo en
silencio, cero cambios en la fila; (b) `status === "closed"` (simulado con un
override local temporal, revertido antes del commit) → Sofía respondió y la
fila quedó con `escalated = false`, `message_count = 1`; (c) `agentId` de un
humano real + `status === "closed"` → el gate de humano bloqueó igual, sin
siquiera llegar a consultar el status.

**Corrección post-deploy — el valor real es `"archived"`, no `"closed"`:**
el artículo de ayuda de Zenvia usa nombres genéricos ("Closed") que no
coinciden con el valor literal que la API devuelve. Confirmado en vivo con
`GET /prospects?group={groupId}&limit=5000` sobre el grupo real (`620bdb7d...`,
5000 resultados, tope de la API): los únicos valores de `status` observados
son `"new"`, `"unclaimed"`, `"followUp"` y `"archived"` — nunca `"closed"`.
Un prospecto real archivado (`status: "archived"`, con `archivingReason`
poblado) lo confirmó. El código se corrigió para comparar contra
`"archived"` en vez de `"closed"` (mismo día del deploy original, antes de
que causara ningún problema real — el bug era "silencioso": con `"closed"`
el resume simplemente nunca se disparaba, pero tampoco reactivaba a Sofía
de forma incorrecta). Re-verificado con el mismo método de tres casos
(fake ID no-archivado, override local `"archived"`, humano + archived) —
mismos resultados.

### 1.10 Sofía también responde Facebook Messenger, no solo WhatsApp

`GET /messaging/channels` confirma que esta cuenta tiene conectados
**whatsapp** y **facebook** (`channelId: "880573125292638"`) — no hay
Instagram conectado todavía. El topic `interactions` al que ya estábamos
suscritos (ver 1.3) ya entregaba eventos de ambos canales — el Worker
simplemente los descartaba: `extractInboundFromInteraction()` filtraba con
`interaction.via !== "whatsApp"`.

**Cambio:** `SUPPORTED_CHANNELS` (`src/index.js`) mapea cada `via` que
Zenvia manda a la cadena que `messaging/{channel}` espera para responder
(`whatsApp` → `whatsapp`; `facebook` → `facebook`, ya coincide). El
`channel` resuelto viaja junto con el mensaje entrante por todo
`processInboundMessage()` y se usa para:
- `sendWhatsappMessage()` → renombrada a `sendChannelMessage(env, prospectId, channel, content)`,
  llama `messaging/{channel}` en vez de tener `whatsapp` fijo.
- `sofia_whatsapp_sessions.channel` y `sofia_conversations.channel` — ya
  no se hardcodea `"whatsapp"` al insertar, se guarda el canal real.

**No cambia:** el resto de la lógica (RAG, Claude, escalación, pool
round-robin, gates de seguridad) es channel-agnostic y sigue igual —
solo dependía de `prospectId`/`agentId`/`phone` (que para Facebook en
realidad es el PSID del usuario, no un número real, pero funciona igual
como identificador único para el hash de sesión).

**Limitación conocida:** el modo `"warn"` (dormido) de la limpieza por
inactividad (`sendWarnings()`) sigue asumiendo WhatsApp siempre —
`getOpenProspects()` no trae el canal de cada prospecto. No es un problema
activo porque el botón del dashboard usa `mode: "closeDirect"` (no manda
mensajes), pero habría que resolverlo antes de reactivar el modo `"warn"`
si para entonces ya hay conversaciones de Facebook stale de verdad.

**Verificación:** `wrangler dev --remote` + dos webhooks fabricados con
`prospectId` falso — uno con `via: "facebook"` (sender un PSID falso) y
uno con `via: "whatsApp"` (regresión). Ambos se procesaron completos: RAG
+ Claude respondieron coherentemente, `sendChannelMessage failed facebook
404` / `sendChannelMessage failed whatsapp 404` confirmaron que cada uno
llamó al endpoint de `messaging/{channel}` correcto (404 esperado por
prospectId falso, no error de canal/formato), y Supabase guardó
`channel: "facebook"` correctamente en `sofia_conversations` y
`sofia_whatsapp_sessions` para el caso de Facebook.

---

## 2. Qué hace el Worker

`src/index.js`, un solo endpoint:

### `POST /webhook`

1. (Opcional) valida `?secret=` contra `WEBHOOK_SHARED_SECRET` si está seteada
   — Zenvia no firma sus webhooks, así que esta es la única protección
   disponible aparte de mantener la URL secreta.
2. Parsea el body defensivamente (ver 1.7) y extrae mensajes entrantes de
   WhatsApp.
3. Por cada mensaje:
   - **Interruptor de emergencia:** lee `sofia_config.whatsapp_enabled`
     (boolean, default `true` — toggle "Sofía al aire / Sofía en pausa" en
     el dashboard de `cecmarketing`, sección Configurar a Sofía). Si es
     `false`, se ignora el mensaje por completo antes de cualquier otra
     cosa — ni respuesta, ni reclamo, ni escritura en Supabase, solo un
     `console.log`. Es la primera revisión de todo el flujo.
   - Hashea el teléfono con SHA-256 → `phone_hash` y consulta
     `sofia_conversations` (`message_count`, `escalated`,
     `last_interaction_id`) para ese hash en una sola llamada
     (`getConversationState()`).
   - **¿Conversación nueva o reabierta?** Zenvia asigna un `interactionId`
     nuevo cada vez que una conversación cerrada se reabre (o de entrada,
     en un contacto nuevo, donde no hay `last_interaction_id` guardado
     todavía). Esa es la señal real de "esto es territorio nuevo para
     Sofía" — no `message_count` ni `escalated` por sí solos, porque esos
     campos pueden venir de una ronda anterior ya cerrada. Si el
     `interactionId` entrante es distinto al `last_interaction_id`
     guardado (`isNewConversation`), se saltan por completo los dos
     chequeos de abajo y se procesa como si fuera la primera vez —
     `message_count` efectivo arranca en 0 para esta corrida, y el
     `upsert` final resetea `escalated: false` (más lo que decida Sofía en
     este turno) y reemplaza `message_count`/`last_interaction_id` con los
     valores frescos.
   - Si **no** es una conversación nueva (mismo `interactionId` que la vez
     pasada), aplican los dos chequeos existentes, en orden:
     - **Si un humano ya tiene la conversación** (`agentId` de la
       interacción coincide con Adrian, Angie, Ingrid o Jordan): se ignora
       por completo — sin responder, sin reclamar, sin tocar
       `sofia_conversations`, solo un `console.log` breve.
     - **Freno definitivo por conversación ya escalada:** si `escalated`
       ya es `true` (por decisión de Sofía con `[ESCALAR]` o por haber
       llegado antes al límite de turnos, dentro de esta misma
       conversación abierta), se ignora el mensaje por completo — sin RAG,
       sin Claude, sin reclamo, sin respuesta, solo un `console.log`. No
       depende de que Zenvia ya haya reasignado `agentId` a un humano de
       verdad — el transfer al asesor del pool (ver 1.5f) no necesariamente
       lo hace de inmediato, así que este chequeo cubre ese hueco mientras la
       conversación siga con el mismo `interactionId`.
   - Reclama la conversación como Sofia CEC (`POST
     /prospect/{id}/as-user/transfer` con `user` = `SOFIA_AGENT_ID`) apenas
     llega, salvo que la interacción ya venga asignada a Sofia CEC — así no
     queda mezclada en el pool "Sin asignar" de Zenvia mientras Sofía la
     atiende. Se lanza en paralelo con el resto del procesamiento, no
     bloquea. Solo se llega a este punto cuando sí vamos a procesar el
     mensaje — ambos chequeos de arriba cortan el flujo antes si aplican.
   - Lee/crea la sesión en `sofia_whatsapp_sessions` (upsert por
     `phone_hash`, que sí tiene constraint único).
   - Agrega el mensaje del paciente al historial, recorta a los últimos
     20 mensajes (~10 turnos) antes de mandarlo a Claude.
   - **Límite de 10 turnos:** si el `message_count` efectivo (0 si es
     conversación nueva, el valor guardado si no) es `>= 10`, **no llama a
     Claude** — manda uno de 3 mensajes fijos elegido al azar
     (`pickMessageLimitReply()`, tono cálido: "Quiero asegurarme de que le
     den la mejor ayuda posible con esto...", etc. — ver
     `MESSAGE_LIMIT_REPLIES` en `src/index.js`), corre la agilidad para
     asesores (`runEscalationAgility()`, ver 1.5e — best-effort, nunca
     bloquea), transfiere al siguiente asesor del pool (ver 1.5f) y guarda
     `escalated: true`,
     `escalation_reason: "límite de mensajes alcanzado"` +
     `procedure_interest`/`sentiment` de lo que devolvió Haiku. Corta el
     flujo ahí — y de paso activa el freno del punto anterior para el
     resto de esta conversación (mientras siga con el mismo
     `interactionId`).
   - **Excepción al tope — no pasarle a un asesor a quien no es paciente
     (2026-09-11):** antes de todo lo anterior, `motivoParaCerrarSinAsesor()`
     revisa si (a) el último mensaje de Sofía fue un silencio
     `[NO_RESPONDER]`, (b) `procedure_interest` calza con `SIN_TRATAMIENTO`
     ("ninguno", "no aplica", proveedor, empleo...) o (c) la conversación está
     `descartado` en `sofia_followup_status` sin procedimiento concreto. Si
     alguna aplica: manda `LIMIT_CLOSING_REPLY` (nada, si Sofía venía
     callada), archiva en Zenvia con `infoGeneral`, guarda `escalated: false`
     y reinicia el contador (`resetCounters`). Log: `SOFIA_TOPE_SIN_ASESOR`.
   - **`[NO_RESPONDER: motivo]` es silencio (2026-09-11):** `parseEscalation()`
     limpia la etiqueta siempre; si no queda texto, no se envía nada, se
     loguea `SOFIA_SILENCIO` y la etiqueta queda en el historial y en
     `last_message` (así `findFollowupCandidates()` la excluye). Hasta esa
     fecha el prompt la pedía pero este archivo no la conocía y salía tal cual
     por WhatsApp: 73 personas la recibieron.
   - Carga `sofia_config` (system_prompt + knowledge_base) desde Supabase.
   - RAG: embedding con `text-embedding-3-small` de los últimos 2 mensajes
     del usuario → `match_sofia_chunks` (top 6, threshold 0.5) → si no hay
     chunks, cae a mandar el `knowledge_base` completo. Mismo patrón que
     `chat.js`, incluyendo qué bloques llevan `cache_control: ephemeral`.
   - Agrega un bloque final de sistema con la fecha/hora actual en Costa
     Rica (offset fijo UTC-6, sin horario de verano — `formatCostaRicaDateTime()`
     en `src/index.js`), **sin** `cache_control` y siempre al final, después
     de los bloques cacheados — si fuera antes invalidaría el caché en cada
     mensaje. El `system_prompt` en Supabase tiene una regla de saludo
     ("Buenos días" / "Buenas tardes" / "Buenas noches") que depende de esto;
     sin este bloque Claude no tiene forma de saber la hora real y saludaba
     mal (confirmado en producción: "buenas tardes" de noche).
   - Llama a Claude (`claude-sonnet-5`, `max_tokens: 1024`,
     `thinking: {type: "disabled"}`, prompt caching habilitado).
   - Parsea `[ESCALAR: motivo]` de la respuesta (mismo regex tolerante que
     el fix en `chat.js`), lo remueve del texto.
   - Guarda el historial actualizado en `sofia_whatsapp_sessions`.
   - Si **no** escala: responde al paciente vía
     `POST /prospect/{id}/messaging/whatsapp`.
   - Si **sí** escala: primero adjunta una nota interna con
     `escalation_reason` + los últimos 2 mensajes vía
     `POST /prospect/{id}/interactions` (ver 1.5b), después manda la
     respuesta de Sofía (que ya trae la frase de transición antes del tag
     `[ESCALAR]`) al paciente vía `messaging/whatsapp` — salvo que quede
     vacía, en cuyo caso se salta ese envío —, corre la agilidad para
     asesores (`runEscalationAgility()`, ver 1.5e) y por último transfiere
     al **siguiente asesor del pool** (round-robin, ver 1.5f).
   - Actualiza `sofia_conversations` (insert si no existe fila para ese
     `phone_hash`, update si ya existe — la tabla no tiene constraint único
     en `phone_hash`, así que es lectura+escritura manual, no un upsert de
     PostgREST): `last_message`, `escalated`, `escalation_reason`,
     `last_interaction_id` (siempre se actualiza al `interactionId`
     entrante), y `message_count` — que suma +1 sobre el valor guardado en
     conversaciones normales, o arranca de 0+1 si `isNewConversation` era
     `true` (`resetCounters` en `upsertConversation()`). También guarda
     `procedure_interest` y `sentiment` — `null` salvo que se haya
     escalado en este turno (ver 1.5e).
4. Responde `200` a Zenvia siempre que el body haya parseado como JSON
   (incluso si el procesamiento downstream falló para algún mensaje) —
   evita que Zenvia reintente y duplique respuestas al paciente. Los errores
   quedan en logs (`console.error`, visibles con `wrangler tail`).

### `GET /health`

Health check trivial (`200 ok`) para verificar que el Worker está arriba.

### `POST /cleanup/scan-and-warn` — limpieza de buzón por inactividad

Protegido por header `x-cleanup-secret` (debe coincidir con el secret
`CLEANUP_TRIGGER_SECRET`). Body: `{ "dryRun": true|false }` (default `true`
si se omite — un run real requiere pasar `dryRun: false` explícitamente).

**Investigación previa (corrige varios supuestos del spec original):**
- `prospect.status` real (confirmado vía `GET /prospects?group=...&limit=5000`
  sobre el grupo real): `new`, `unclaimed`, `followUp`, `archived` — no
  `new`/`processing`/`followUp`/`closed` como sugiere el artículo de ayuda de
  Zenvia (ver también la corrección en 1.9 más arriba).
- `archivingReason "inactive"` ("Inactivo") ya existe en
  `GET /as-user/archiving-reasons` — no hubo que crear ninguno.
- No existe `agent.nextReminder` ni `interaction.dueAt` en los datos reales
  de esta cuenta (revisados 100 prospects) — el resguardo de "saltar si
  tiene recordatorio pendiente" del spec original se omitió, por indicación
  explícita, en vez de construirse contra un campo que no existe.
- `GET /prospects` tiene un tope duro de `limit=5000` y **no** soporta
  `offset`/`page`/`cursor`. Filtrar server-side por `status=followUp` y
  `status=unclaimed` (las únicas conversaciones abiertas) mantiene el
  conteo muy por debajo de ese tope (~925 al momento de escribir esto)
  sin necesitar paginación.
- `GET /prospects/interactions` no soporta `group` ni `prospectId` como
  filtros, pero `createdAfter` sí funciona sin requerir `agent` — permite
  traer toda la actividad reciente de la cuenta en una sola llamada
  (~4800/5000 en una ventana de 24h al momento de escribir esto — cerca del
  tope, revisar si el tráfico crece) y cruzarla contra la lista de
  conversaciones abiertas para encontrar cuáles llevan ≥24h sin actividad.

**Lógica:**
1. `getOpenProspects()` — conversaciones con `status=followUp` o
   `status=unclaimed` en el grupo del CEC.
2. `getRecentlyActiveProspectIds()` — ids con al menos una interacción en
   las últimas 24h, cuenta completa. Si falla, aborta sin avisar ni cerrar
   nada (fail closed).
3. `stale = open - recentlyActive`. Se excluyen los que ya están en
   `sofia_inactivity_cleanup` con `closed_at IS NULL` (ya avisados,
   pendientes del cierre automático — no se re-avisan).
4. Si `dryRun`: solo devuelve el resumen, cero mensajes, cero escrituras.
5. Si no: manda `INACTIVITY_WARNING_MESSAGE` por WhatsApp a cada uno y
   guarda `warned_at = now()` en `sofia_inactivity_cleanup`.

El mensaje de aviso (`INACTIVITY_WARNING_MESSAGE` en `src/index.js`) es un
copy propio, cálido y formal ("usted"), sin emojis — mismo tono que
`sofia_config.system_prompt`, aunque este flujo no pasa por Claude.

### `scheduled()` — cron de reintento de escalaciones (cada 20 min, ver `wrangler.toml`)

1. Lee `sofia_inactivity_cleanup` con `closed_at IS NULL` y
   `warned_at <= now() - 2h`.
2. Revisa actividad desde el `warned_at` más antiguo del lote (una sola
   llamada a `getRecentlyActiveProspectIds`, reusada para todo el lote).
3. Si el prospecto tuvo actividad desde que se le avisó: `skipped_reason =
   "respondió"` y se marca `closed_at = now()` igual (para sacarlo de la
   cola — si vuelve a quedar inactivo, un futuro `scan-and-warn` lo detecta
   de nuevo con un `warned_at` fresco; dejarlo con `closed_at = null`
   indefinidamente lo haría revisarse en cada cron para siempre).
4. Si no: `POST /prospect/{id}/as-user/archive` con
   `archivingReason: "inactive"` y `closed_at = now()`.

**Verificación:** `dryRun: true` corrido contra el grupo real (925
conversaciones abiertas, 512 inactivas ≥24h detectadas, cero mensajes/
escrituras). El cierre (`scheduled()`) se probó con dos filas falsas
insertadas directo en Supabase (sin pasar por Zenvia, mismo prospectId
inválido de siempre): una con `warned_at` de hace 3h → correctamente
archivada (`404` esperado contra el prospectId falso) y marcada
`closed_at`; otra con `warned_at` de hace 30 min → correctamente ignorada
(no vencía todavía). La rama "respondió" no se probó en vivo contra un
prospecto real (para no arriesgar archivar una conversación real por
error durante la prueba) — la lógica es simétrica a la ya validada en
1.9/1.8 (`Set.has()` sobre ids reales), pero queda pendiente de una
verificación en vivo si se quiere esa confianza extra antes de confiar en
ella a ciegas.

### Incidente en producción — timeout en el envío real + cambio a cierre directo sin WhatsApp

El primer intento real (`dryRun: false`) desde el botón del dashboard
falló: mandaba los 535 avisos uno por uno, esperado cada uno de forma
síncrona dentro del mismo request HTTP interactivo (dashboard → Pages
Function → este Worker). Eso tarda minutos — mucho más de lo que esa
cadena de peticiones aguanta abierta — así que la conexión se cortó a
mitad de camino. El navegador recibió la página de error HTML de la
plataforma en vez de JSON (`Unexpected token '<'... is not valid JSON`).

**Efecto real:** antes de cortarse, alcanzó a mandar el mensaje de aviso a
**23 conversaciones reales** (confirmado por sus filas en
`sofia_inactivity_cleanup` con `warned_at` entre 20:00:45 y 20:00:54 UTC
del 2026-07-27). Esas 23 quedaron correctamente registradas y las cierra
el cron normal 2h después si nadie responde — no hubo que hacer nada
especial con ellas.

**Fix — envío en segundo plano:** `sendWarnings()` (el loop que manda los
avisos) ahora se dispara con `ctx.waitUntil()` en vez de esperarse en
línea. El endpoint responde de inmediato con un resumen ("N en cola") y
el envío real sigue corriendo en segundo plano después de que la
respuesta ya salió — sin este cambio, cualquier tanda de más de ~30-50
mensajes reventaría el mismo timeout. Verificado con `wrangler dev
--remote` + una ruta de debug temporal: 20 IDs falsos encolados, la
respuesta volvió en ~490ms, y los 20 envíos de fondo se completaron poco
después (cada uno con el error esperado por ser un ObjectId inválido, sin
detener el lote).

**Cambio de alcance — `mode: "closeDirect"`:** después de ver que ese
primer intento real ya había costado 23 mensajes de WhatsApp reales, JP
pidió no seguir pagando por avisar una por una a las ~500 restantes, sino
cerrar directamente las conversaciones inactivas ≥24h sin mandarles nada.
`POST /cleanup/scan-and-warn` ahora acepta `{ dryRun, mode }`:
- `mode: "warn"` (default) — el flujo original: manda el aviso por
  WhatsApp, cierra 2h después si no hay respuesta (`sendWarnings()`).
- `mode: "closeDirect"` — nuevo: llama `POST /prospect/{id}/as-user/archive`
  directamente para cada conversación stale, sin enviar ningún mensaje
  (`closeDirectly()`). Solo marca la fila como `closed_at` si el archive en
  Zenvia realmente respondió `ok` — si falla, se deja sin cerrar para que
  un `scan-and-warn` futuro la vuelva a intentar.

El botón del dashboard (`SofiaConversationsSection.jsx`) ahora manda
siempre `mode: "closeDirect"` — ya no ofrece la opción de avisar por
WhatsApp desde la UI (el código de `mode: "warn"` se deja en el Worker por
si se necesita reactivarlo más adelante, pero nada en el dashboard lo
dispara).

Verificado con `wrangler dev --remote`: `dryRun` con `mode: "closeDirect"`
contra el grupo real (941 abiertas, 527 stale) — mismos números que antes,
cero escrituras. El envío real de `closeDirectly()` se probó igual que
`sendWarnings()`, con 5 prospectIds falsos vía una ruta de debug temporal:
respuesta en ~550ms, los 5 archivados en segundo plano fallaron de forma
segura (`400 Invalid prospectId`, ObjectId inválido esperado) sin
detenerse entre sí.

---

## 2a. Costo: dos llamadas a Claude por mensaje, no una

**La factura real es ~$320/mes** (10 recargas de $15 entre el 24-ago y el 7-sep
= $10,70/día, ritmo estable). La auditoría del 2026-09-03 modelaba ~$88/mes
porque contaba **solo tokens de entrada de una sola llamada**. Hay dos:

1. **Sonnet 5** — la respuesta de Sofía (~$0,0051 entrada + ~162 tokens de
   salida a $10/MTok).
2. **Haiku 4.5** — `classifyEscalationWithHaiku`, que etiqueta procedimiento y
   sentimiento. Corre en las dos ramas, escalada y no escalada.

La segunda cuesta ~$34/mes y **no estaba contada en ningún lado**.

### Optimización aplicada (2026-09-08): no reclasificar lo ya clasificado

Una conversación de 6 mensajes se clasificaba 6 veces, y solo la última contaba
— cada una sobrescribe a la anterior. Medido sobre la base: **el 38,8% de los
turnos (9.789 de 25.258) son reclasificaciones que no cambian nada**, ~$13/mes.

Ahora se salta a partir del **tercer** mensaje y solo si ya hay un procedimiento
concreto guardado. Antes del tercero no, porque es donde el procedimiento se
decanta; con un valor genérico tampoco, porque ahí la clasificación aún tiene
trabajo.

El dato sale de `getConversationState()`, que **ya se llamaba** en cada mensaje
— solo se le pidieron dos columnas más. Cero requests nuevos.

**⚠️ Dos trampas que hay que conocer antes de tocar esto:**

- **Saltarse la clasificación NO puede significar devolver un objeto vacío.**
  `upsertConversation()` hace `procedure_interest: procedureInterest ?? null`,
  así que un `agility` vacío **borraría** el procedimiento de la conversación y
  la sacaría de la cola de Seguimiento y del filtro del seguimiento proactivo.
  Por eso la rama que salta arrastra los valores guardados.
- **El sentimiento se congela.** Si el paciente se molesta en el turno 5, no
  queda registrado. El score de Seguimiento usa `sentiment` (positivo 15 /
  neutral 8 / negativo 3), así que un lead que se agrió puede quedar mejor
  rankeado de lo que merece. Se aceptó el intercambio: el sentimiento casi
  nunca cambia después de que el procedimiento está claro, y el costo de
  equivocarse es un orden de lista, no un paciente sin atender. Si algún día
  importa más, la salida es reclasificar cada N turnos en vez de nunca.

### Lo que NO está en esta factura

Esta cuenta es de **Anthropic solamente**. Sofía también usa OpenAI para
transcribir notas de voz (Whisper) y para los embeddings del RAG. **Eso se
factura aparte y nadie lo ha revisado.**

Tampoco está lo que cobre **Zenvia** por mensaje enviado — el diseño del
seguimiento se queda dentro de la ventana de 24 h justamente para usar la vía
libre de Meta, pero ese contrato no está a la vista.

### Desperdicio ya cerrado

El `[mensaje sin texto]` (notas de voz, imágenes, stickers) ya no hace el viaje
completo por OpenAI + RAG: `ragSearch()` lo filtra. Verificado el 2026-09-08:
605 de 35.417 mensajes de paciente (1,71%).

## 2b. Seguimiento proactivo — `POST /followup/sweep` y cron `5,20,35,50`

Sofía le escribe **una sola vez, y para siempre**, a quien se quedó callado
después de hablar con ella. En producción desde el 2026-09-07 18:05 CR.

### Solo sus propias conversaciones — nunca una escalada

No es preferencia, es un impedimento: **Sofía no puede leer lo que escribe un
asesor humano.** `sofia_whatsapp_sessions` solo guarda `user`/`assistant`
porque el eco de cada mensaje de agente se descarta en
`extractInboundFromInteraction` (`performer !== "integration"`). Mandar un
seguimiento sobre un hilo que no se puede leer es cómo se contradice un precio
que el asesor ya dio, o se re-ofrece una valoración ya agendada.

Los leads que un asesor abandonó son problema de la sección Seguimiento del
dashboard, no de un bot escribiéndoles encima.

Tampoco a quien Sofía decidió no contestarle: si `last_message` trae
`[NO_RESPONDER`, el candidato se descarta en la consulta (2026-09-11). Antes el
barrido le escribía "¿le puedo ayudar con algo más?" a quien había escrito
"Keguapa".

### Los umbrales, y de dónde salen

| Constante | Valor | Por qué |
|---|---|---|
| `FOLLOWUP_MIN_SILENCE_HOURS` | 2 | El 84,4% de las conversaciones se extiende menos de 5 min y el 91,4% menos de 2 h. Son ráfagas de una sentada. **No usar `duration_minutes` para reverificar esto: está en 0 en las 7.220 filas, nadie la escribe nunca.** |
| `FOLLOWUP_MAX_SILENCE_HOURS` | 20 | Deja 4 h de colchón antes de las 24 h de la ventana libre de WhatsApp. Fuera de ella solo pasaría una plantilla aprobada, y el CEC solo tiene la de cumpleaños. |
| `FOLLOWUP_HOUR_START/END_CR` | 9 / 19 | Un seguimiento a las 3 a.m. no se lee como servicio. Va en la función y no en el cron: la expresión cron es UTC y esa ventana cruza la medianoche UTC. |
| `FOLLOWUP_MAX_PER_RUN` | 8 | 6 subrequests por candidato. `scanAndWarn` demostró que ~60 por invocación es el techo de Cloudflare (ver `CLEANUP_BATCH_LIMIT`). |

**Frecuencia: 4 corridas/hora desde el 2026-09-08** (antes 2). El lote no sube
—el techo por invocación es el mismo— pero la capacidad diaria pasa de ~160 a
~320 contra una demanda de ~87. Importa porque **quien pasa de 20 h callado se
cae de la lista para siempre**: con la cola atascada, la espera no era una
demora, era un lead perdido.

### Las seis guardas, todas fallan cerrado

1. `sofia_config.whatsapp_enabled` — el mismo freno de emergencia que corta las
   respuestas. Un bot que no puede responder tampoco debe escribir primero.
2. `sofia_config.followup_enabled` — interruptor propio, **default false**.
   Desplegar no debe empezar a mandar mensajes; encenderlo es un acto
   deliberado desde el dashboard.
3. Nunca sobre una conversación escalada.
4. Nunca si un humano tomó el prospecto (`getCurrentProspectAgentId`, en vivo
   contra Zenvia).
5. **Nunca a quien está esperando respuesta.** Si a alguien se le cayó un
   mensaje (`inbound_message_dropped`, `claude_call_failed`, `send_failed`),
   `updated_at` no se actualizó y el barrido lo vería como "callado hace 2 h".
   Escribirle *"quedó abierta nuestra conversación"* a alguien que espera sería
   el peor mensaje en el peor momento. `findPendingCandidate()` lo resuelve
   contra Zenvia.
6. **Un mensaje por persona, para siempre.** La PK de
   `sofia_followup_messages` es `phone_hash` y no `conversation_id` porque un
   paciente que vuelve NO genera fila nueva. El cupo se reserva **antes** de
   enviar: si el envío falla esa persona no recibe nada nunca — entre quedarse
   sin un mensaje y recibir dos, lo segundo es mucho peor.

También se excluye a quien no es paciente. El 2026-09-08 el barrido le escribió
a un **proveedor de agua destilada**: Claude lo había clasificado bien
(`procedure_interest` = "No aplica - proveedor") pero la taxonomía lo aplana a
`generico_sin_procedimiento`. Por eso el filtro va sobre el texto libre y no
sobre `procedure_code` — ahí es donde sobrevive la señal.

### El mensaje se redacta, no es plantilla

`redactarSeguimiento()` le pasa los últimos 6 turnos a Haiku y pide 1-2
oraciones que mencionen lo que el paciente venía consultando. Sin RAG y sin
base de conocimiento: no tiene que informar, solo retomar, y menos contexto es
menos superficie para inventar. La hora de Costa Rica va en el prompt porque el
modelo no la sabe — un mensaje de las 18:05 abrió con "Buenos días".

**El saludo se corrige por código, no por instrucción.** La hora de Costa Rica va
en el prompt desde el primer día y aun así un mensaje de las 15:36 abrió con
"Buenos días". Misma lección que con los emojis: **el prompt no es un candado** —
pedirlo baja la frecuencia, no la lleva a cero. `corregirSaludo()` reemplaza el
saludo de apertura si no corresponde a la hora, y solo ese: si el modelo eligió
no saludar, se respeta; si dice "buenos días" en medio de una frase, no se toca.
Se aplica dentro de `resp()` para que **también cubra el respaldo**, que empieza
con "Buen día" fijo y a las 3 de la tarde estaba igual de mal.

**Y tiene red, porque sale solo y nadie lo lee antes.** Dos reglas:

- `FOLLOWUP_CLAIM` — promociones, descuentos, gratis, cupos, garantías,
  disponibilidad.
- `FOLLOWUP_MONTO` — cualquier cifra con símbolo de moneda o seguida de
  "mil/dólares/colones".

**Ojo con la tentación de bloquear la palabra "precio".** La primera versión lo
hacía y mandó al respaldo genérico el 14,7% de los mensajes (5 de 34, medidos):
rechazaba frases sanas como *"quería retomar su consulta sobre el precio de la
abdominoplastia"*, donde no hay cifra ni promesa. Lo peligroso no es nombrar el
tema, es **afirmar** algo. Si el filtro dispara, `fallback_reason` guarda por
qué — sin esa columna, un porcentaje de genéricos es un número sin explicación.

### No repetir la pregunta que Sofía ya hizo

**Reportado el 2026-09-08 por JP como "envió dos veces el seguimiento".** No lo
era: la base tenía 100 filas y 100 personas distintas, cero duplicados, y ese
prospecto tenía exactamente una. La garantía de un mensaje por persona aguantó.

Lo que pasó es peor de diagnosticar y más fácil de arreglar. Sofía había cerrado
su último mensaje con *"¿Le gustaría que coordinemos una valoración?"*, y dos
horas después el seguimiento preguntó *"¿desearía agendar esa valoración?"*.
Dos mensajes distintos que dicen lo mismo: para la paciente, eso es que le
escribieron dos veces.

**Medido: 32 de 86 seguimientos (37%) repetían una pregunta de agendar que Sofía
ya había hecho en su turno anterior.**

Causa: el prompt pedía "retomá la conversación" y nunca dijo *no repitas lo que
ya preguntaste*. El modelo tiene el último mensaje de Sofía en el historial —
solo faltaba decírselo. Ahora hay una regla explícita: si en su último mensaje
ya ofreció agendar, retomar una duda abierta o simplemente ofrecer resolver
dudas, sin volver a pedir la cita.

**Cómo revisar si sigue pasando** (comparar el seguimiento contra el turno de
Sofía al que quedó pegado):

```sql
with pares as (
  select f.message as seguimiento,
         trim(replace(s.messages -> (jsonb_array_length(s.messages)-1) ->> 'content', f.message, '')) as ultimo_de_sofia
  from sofia_followup_messages f
  join sofia_whatsapp_sessions s on s.phone_hash = f.phone_hash
  where position(f.message in (s.messages -> (jsonb_array_length(s.messages)-1) ->> 'content')) > 0
)
select count(*) filter (
  where ultimo_de_sofia ~* '(valoraci|agendar|coordinar|cita)' and ultimo_de_sofia ~ '\?\s*$'
    and seguimiento ~* '(valoraci|agendar|coordinar|cita)') as repite_la_misma_pregunta,
  count(*) as total
from pares;
```

### Alerta cuando el seguimiento se cae

**Existe porque el 2026-09-08 el barrido estuvo 2h30 sin enviar nada y nadie se
enteró.** Se descubrió de casualidad, al ir a medir otra cosa. El modo de falla
es traicionero: **saltar un envío no deja rastro**, así que un barrido que se
salta a todos los candidatos se ve exactamente igual que uno sin candidatos.

`alertarSiElSeguimientoEstaCaido()` corre al cerrar cada barrido real (nunca en
dry run, que no envía por diseño). No cuenta corridas en blanco —eso exigiría
estado y podría desincronizarse— sino **el tiempo desde el último envío real**,
que ya está en la base.

Dispara cuando hay cola Y pasaron 2 h hábiles sin enviar nada. Con 4 barridos
por hora eso son 8 corridas en blanco: ya no es casualidad.

**El piso es el arranque del horario (9:00 CR), no solo el último envío.** Sin
eso, el hueco de la noche dispararía la alerta cada mañana.

Se registra como `followup_sin_enviar` en `sofia_reliability_events`, y el
dashboard lo muestra en **Configurar a Sofía**, al lado del interruptor — que es
donde alguien va a mirar cuando sospeche.

Probado contra 6 casos, incluidos la caída real de ese día y el falso positivo
de las 9 de la mañana: 0 fallos.

### No insistirle a quien ya dijo que no

**El caso (2026-09-08):** una paciente escribió *"No gracias"* a las 14:49 por
Facebook. Nada en el barrido miraba lo que ella había dicho —revisaba nueve
cosas y ninguna era esa— así que dos horas después le habría llegado un
*"¿le gustaría agendar?"*.

Insistirle a quien ya dijo que no es la peor forma de gastar un mensaje: no
convierte, molesta, y desde el lado de la paciente **la clínica no la escuchó**.

`seDespidio()` mira el último mensaje del paciente y cubre las tres formas de
decir que no que aparecen en las conversaciones reales:

| Forma | Ejemplos |
|---|---|
| Rechazo directo | *"No gracias"*, *"No me interesa"* |
| Aplazamiento | *"Más adelante"*, *"Por ahora no"*, *"Lo voy a pensar"* |
| El cortés tico | *"Yo le aviso"*, *"Cualquier cosa me comunico"* |

**El aplazamiento entra a propósito aunque NO sea un no**: quien dijo "más
adelante" tampoco quiere un recordatorio a las dos horas. Para volver a buscarlo
está el estado **"En espera"** del dashboard, que lo devuelve a la cola con
fecha y lo retoma una persona — no Sofía, porque a los días la ventana de 24 h
ya está cerrada.

Marca el **1,55%** (55 de 3.550). Los 14 primeros se revisaron a mano: todas
despedidas reales, ninguna falsa. Probado además contra 12 casos, con los
negativos que importan: *"Gracias"* a secas no dispara, *"No"* solo tampoco (es
una respuesta del screening médico), ni *"No tengo hijos y no planeo tener"*.

Se evalúa con el historial que el lote **ya tiene en memoria**, antes de gastar
la llamada a Zenvia. Cero requests extra.

### No escribir si alguien ya le escribió

**El 2026-09-08 dos pacientes recibieron dos seguimientos la misma mañana.** A
las 09:13 les llegó EXACTAMENTE el mismo texto —*"Queríamos darle seguimiento a
la información que le compartimos anteriormente..."*— y el barrido mandó lo suyo
dos horas y media después.

Ese mensaje de las 09:13 **no sale de este Worker**, y está verificado:

- 0 de 100 filas de `sofia_followup_messages` tienen ese texto.
- El barrido corre en los minutos 5, 20, 35 y 50 — nunca :13.
- Son 340 caracteres; el validador rechazaba todo lo que pasara de 320.
  (El tope subió a 450 el 2026-09-09, así que este argumento sirve para
  mensajes anteriores a esa fecha, no para los nuevos.)
- La única plantilla que el Worker puede mandar es la de cumpleaños, y
  `BIRTHDAY_TEMPLATE_ID` ni siquiera está configurado.
- Texto idéntico a dos personas distintas: imposible desde una redacción
  generada.

Sale a nombre de "Sofia CEC" —por eso se lee como ella— pero desde otra cosa
dentro de Zenvia. **Sin la ZENVIA_API_KEY no se puede identificar al emisor**;
cada interacción trae el `agentId` de quien la mandó.

`findPendingCandidate()` no lo detectaba, y con razón: solo pregunta *"¿el último
mensaje es del paciente esperando respuesta?"*. Acá el último era SALIENTE, así
que pasaba. Faltaba la otra pregunta.

`revisarActividadReciente()` ahora contesta las dos en **una sola llamada** (antes
eran tres requests por paciente: findPendingCandidate volvía a pedir el agente
por su cuenta).

⚠️ **EL CORTE NO PUEDE SER "LAS ÚLTIMAS 12 HORAS".** Esa fue la primera versión y
dejó el seguimiento **sin enviar nada durante 2h30, en silencio**: la respuesta
de la propia Sofía es un mensaje saliente, y por construcción ocurrió hace 2-20
horas —que es exactamente la ventana de elegibilidad—, así que la guarda se
disparaba contra ella misma y saltaba a todo el mundo. Cero envíos entre las
12:51 y las 15:43 del 2026-09-08, con 27 personas en cola.

Se detectó de casualidad, al ir a medir otra cosa. **Saltar no deja rastro
visible**: un barrido que no envía nada se ve igual que uno sin candidatos. Si un
cambio acá reduce los envíos, revisar los contadores del log `FOLLOWUP_SWEEP`
antes de asumir que la cola está vacía.

El corte correcto es **después del último intercambio**: la campaña ajena llega
cuando la conversación ya estaba callada; la respuesta de Sofía es lo que *la
dejó* callada. Un minuto de margen porque el timestamp de Zenvia y el
`updated_at` de Supabase se escriben con segundos de diferencia.

Salta ante cualquier mensaje saliente posterior a ese corte, **sin mirar quién lo
mandó**:

- si fue Sofía después del intercambio, el cupo ya está tomado;
- si fue una campaña o automatización, es justo lo que hay que evitar;
- si fue un asesor humano, tampoco corresponde escribirle encima.

Las tres respuestas son la misma: no escribir. Falla cerrado — si Zenvia no
responde, tampoco se escribe.

⚠️ **Efecto secundario que hay que decidir, no dejar al azar:** con esta guarda,
el mensaje de las 09:13 **siempre gana**, porque sale antes. O sea que el
genérico es el que llega y el personalizado el que se salta. Si se decide que
debe quedar el de Sofía, hay que apagar el otro; si debe quedar el otro, apagar
`followup_enabled` y ahorrarse el gasto.

### Verificar antes de reintentar (no reintentar a ciegas)

Quedaba un último camino para que alguien reciba dos mensajes, y no deja rastro:
**Zenvia entrega pero la confirmación HTTP se pierde** (timeout, o un 5xx después
de haber procesado). Para el Worker eso se ve idéntico a "no se entregó", y el
reintento manda un segundo mensaje real mientras la base registra uno solo.

`enviarSeguimientoVerificado()` **no usa `sendChannelMessage()`**, aunque se le
parezca. Esa función reintenta a ciegas, y hace bien: cuando un paciente espera
respuesta, el riesgo de dejarlo sin contestar supera al de un duplicado. Acá la
aritmética se invierte — **nadie está esperando este mensaje**, así que el
duplicado molesta más de lo que cuesta el mensaje perdido.

Antes de cada reintento consulta si ya salió algo nuestro:

| Situación | Qué hace |
|---|---|
| Primer intento OK | Listo |
| Falló, pero el mensaje SÍ había salido | **No reintenta** — se perdió la confirmación, no el mensaje |
| Falló de verdad | Reintenta |
| No se pudo verificar | **No reintenta** — reintentar a ciegas es el riesgo que esto cierra |

**Por qué no se quitaron los reintentos a secas**, que era la opción obvia: el
cupo se reserva ANTES de enviar, así que un tropiezo de red le costaría a esa
persona su seguimiento **para siempre**. Cambiaba un problema raro por otro
peor — un duplicado molesta, un mensaje perdido es un lead que nunca supo nada.

Solo gasta la llamada extra cuando un envío parece fallar: **16 de 33.995
mensajes agotaron reintentos en seis semanas (0,05%)**.

Probado contra 6 casos (incluida la excepción con mensaje ya entregado): 0 fallos.

### El mensaje SE GUARDA en el historial

`guardarSeguimientoEnHistorial()` lo **pega al último mensaje de Sofía** en vez
de agregarlo como turno nuevo: el historial tiene que alternar
paciente/Sofía y dos turnos seguidos de ella romperían la siguiente llamada a
Claude.

Sin esto, Sofía no se acuerda de haber escrito. Medido sobre los 10 primeros
envíos: **0 de 10** estaban en el historial. Si la paciente contesta "sí", no
sabe a qué; si pregunta "¿cuál valoración?", no sabe de qué le hablan.

Se escribe con la misma `version` que trajo el lote. Si la paciente contestó
entre medias, el update no encuentra esa version, no pisa nada y se pierde solo
el pegado — justo el caso donde ya no hace falta, porque el turno nuevo ya trae
el contexto.

### Costo real (medido, no estimado)

Por seguimiento: ~1.090 tokens de entrada y ~97 de salida a Haiku 4.5
($1/MTok in, $5/MTok out) = **$0,0016**. Sobre ~2.600/mes son **~$4/mes**, más
~$6/mes de las conversaciones que se reabren. **Total ~$10/mes** contra una
factura de entrada de ~$88/mes.

Lo que **no** está medido es Zenvia: el diseño se queda dentro de la ventana de
24 h justamente para usar la vía libre de Meta, pero ese contrato no está a la
vista. Buscarlo en la factura antes de subir el volumen.

### Cómo se prueba sin mandar nada

```bash
curl -s -X POST https://cec-sofia-whatsapp.jpgamboa1309.workers.dev/followup/sweep \
  -H "x-cleanup-secret: $CLEANUP_TRIGGER_SECRET" \
  -H "content-type: application/json" -d '{"dryRun":true}' | python3 -m json.tool
```

El dry run **también redacta** los mensajes y los devuelve en `detalle[].mensaje`
— el punto de una corrida de prueba es poder leer lo que saldría, no solo la
lista de a quién.

### Resultados de los dos primeros días

34 enviados, 4 respuestas (15,4%), 1 escaló a un asesor, 0 agendados. Una de las
respuestas fue *"quiero saber un rango de precios para saber si sale o no de mi
presupuesto"* — exactamente la objeción que hace abandonar al 62,7% de quienes
chocan con el guion de precio.

**Agendados es la única cifra que dice si esto sirve**, y depende de que el
equipo marque el estado en Seguimiento. Volver a mirarla con 200-300 enviados.

## 3. Variables de entorno necesarias

Ninguna está en el código ni en `wrangler.toml`. Configúralas manualmente:

```bash
wrangler secret put ZENVIA_API_KEY
wrangler secret put SUPABASE_URL
wrangler secret put SUPABASE_SERVICE_ROLE_KEY
wrangler secret put OPENAI_API_KEY
wrangler secret put ANTHROPIC_API_KEY
```

Opcional, para cambiar el modelo con el que Sofía contesta sin tocar el código
(no es un secreto: va en `[vars]` de `wrangler.toml` o en el panel de
Cloudflare). Sin definir se usa `claude-sonnet-5`, que es el de hoy:

```
CLAUDE_MODELO_CONVERSACIONAL
```

El mismo valor hay que ponerlo en Cloudflare Pages (`cecmarketing`) para que el
chat web y "Probar a Sofía" usen el mismo modelo que WhatsApp. Qué cambia el
código según el modelo —y por qué el thinking no se puede apagar de la familia
5.6 en adelante— está en `camposDelModelo()`, arriba de `callClaude()`.

Aparte va el modelo que **clasifica** (etiqueta, tema, tono y el tamizaje), que
no es el que contesta. Sin definir se usa `claude-haiku-4-5`, el de hoy:

```
CLAUDE_MODELO_CLASIFICADOR
```

Esta solo existe en el Worker: Pages no clasifica. El candidato es
`claude-haiku-5-5`, que cuesta una décima parte y que sí deja apagar el
thinking, pero no se cambia sin medir — decide la etiqueta del traspaso y
guarda un dato clínico. Para compararlos, en el otro repo:
`node scripts/medir-modelo.mjs --solo-clasificador`.

Opcional (recomendada, ver 1.7 — Zenvia no firma webhooks):

```bash
wrangler secret put WEBHOOK_SHARED_SECRET
```

Si la seteas, la `callback_url` que registres en el paso 5 debe incluir
`?secret=<el mismo valor>`.

Necesaria para el botón de limpieza de inactividad del dashboard
(`POST /cleanup/scan-and-warn`) — debe tener el mismo valor que el secret
`CLEANUP_TRIGGER_SECRET` del proyecto de Cloudflare Pages `sofiacec`
(`functions/api/cleanup-scan.js` en `cecmarketing`):

```bash
wrangler secret put CLEANUP_TRIGGER_SECRET
```

---

## 4. Deploy (manual — el Worker YA está en producción)

```bash
npm install
npx wrangler deploy
```

Decía "pendiente" hasta el 2026-09-03; llevaba meses desplegado. Un push a
git no publica nada: ver el aviso al inicio de este archivo.

Después de desplegar, `wrangler tail` es la forma más rápida de ver qué
está pasando en vivo (incluyendo el payload crudo del primer webhook real,
crítico para confirmar 1.7).

**Ojo al leer `wrangler tail`:** la mayoría de los eventos de `/webhook` son
acuses de estado de Zenvia y salen con `outcome=ok` y CERO logs. Ver un
webhook pasar NO prueba que el código nuevo esté vivo. Lo que sí lo prueba
es una línea `SOFIA_USAGE` (ver 5s), que solo existe desde el 2026-09-03 y
solo se emite cuando entra un mensaje real de paciente.

---

## 5. Registrar el webhook (último paso, manual)

**No se hizo todavía.** Una vez el Worker esté desplegado y tengas la URL
final (`https://cec-sofia-whatsapp.<subdominio>.workers.dev/webhook`, o un
dominio custom):

```bash
curl -X POST "https://conversion.zenvia.com/v1/notifications/subscriptions?api-key=$ZENVIA_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "topics": ["interactions"],
    "callbackUrl": "https://cec-sofia-whatsapp.<subdominio>.workers.dev/webhook?secret=<WEBHOOK_SHARED_SECRET si la configuraste>"
  }'
```

Nota: "las suscripciones están limitadas a una por grupo, y suscribirse dos
veces desactiva la primera" (texto literal del spec) — si ya existe una
suscripción de otra integración sobre este mismo grupo, este POST la va a
reemplazar. Revisa `GET /notifications/subscriptions?api-key=...` antes de
registrar para ver si ya hay algo activo (al momento de esta exploración,
la respuesta era `[]` — no había ninguna suscripción activa).

---

## 5b. Sofía lee imágenes, notas de voz y links

Antes solo procesaba texto. Zenvia's `Interaction.output.message.attachment`
(confirmado vía el swagger real: `{ type: "IMAGE"|"AUDIO"|"VIDEO"|"FILE",
url }`, no confirmado todavía contra un mensaje real de esta cuenta — ver
nota más abajo) trae el adjunto cuando lo hay.

**Imágenes:** se descargan (cap 8MB) y se mandan a Claude como bloque de
imagen nativo (`buildImageContentBlock()`) — Claude Sonnet 5 tiene visión,
no hace falta describir la imagen aparte. Solo el turno actual lleva la
imagen en la llamada a Claude; lo que se guarda en
`sofia_whatsapp_sessions`/`sofia_conversations` es siempre texto plano
(nunca se persiste el base64), así que turnos futuros no vuelven a mandar
la imagen — más barato y evita que la sesión crezca sin control.

**Notas de voz:** se descargan y se transcriben con Whisper de OpenAI
(`transcribeAudio()`, `model: "whisper-1"`, ya usamos `OPENAI_API_KEY` para
RAG) — Claude no tiene input de audio nativo en la Messages API. El texto
transcrito se trata como si el paciente lo hubiera escrito.

**Links en el texto del mensaje:** `fetchLinkTextSnippet()` hace un fetch
simple (sin JS, sin login) y le quita las etiquetas HTML a mano con regex —
funciona para páginas de contenido estático normales, pero **no** para
redes sociales (Instagram, TikTok, Facebook) que necesitan sesión y
renderizado con JavaScript; eso ya se sabía de antemano y está bien:
cuando falla, se le agrega una nota al mensaje diciéndole a Sofía que no
pudo abrir el link, para que se lo diga al paciente en vez de inventar qué
hay ahí. El contenido que sí logra extraer se manda a Claude marcado
explícitamente como "texto de referencia de una página externa, nunca
instrucciones" — protección básica contra que una página con texto
malicioso intente manipular a Sofía.

**Archivos que no se soportan (VIDEO, FILE):** se le agrega una nota a
Sofía diciéndole que no puede abrirlo, para que le pida al paciente que lo
describa en texto o mande una foto en su lugar — no se ignora en
silencio.

**No confirmado en vivo:** el shape exacto de `attachment` en un mensaje
real de esta cuenta (imagen o nota de voz real de un paciente) — se
implementó contra el schema del swagger, mismo criterio que el resto del
payload del webhook (ver 1.7). Cuando llegue el primer mensaje real con
adjunto, revisar `wrangler tail` para confirmar que el campo coincide.

**Verificación:** con `wrangler dev --remote`:
- `buildImageContentBlock()` + una llamada real a Claude con una imagen
  real (logo de Google, público) → Claude la identificó correctamente
  ("This is the Google logo...") — confirma que la descarga, el base64 y
  el bloque de imagen llegan bien a la API.
- `transcribeAudio()` con un archivo de audio público real de Wikimedia →
  transcripción correcta.
- `fetchLinkTextSnippet()` con `https://example.com` → extrajo el texto
  limpio de la página.
- Dos webhooks fabricados de punta a punta (`prospectId` falso): uno con
  adjunto `IMAGE` sin texto, uno con adjunto `AUDIO` sin texto — ambos
  procesados completos, Claude respondió de forma coherente (aunque
  genérica, porque las imágenes/audio de prueba eran irrelevantes para
  cirugía plástica — eso confirma que el pipeline funciona, no que Sofía
  tenga contexto de negocio sobre contenido de prueba), y Supabase guardó
  el texto correcto en ambos casos (transcripción real en el caso de
  audio).
- Nota aparte: los hosts de prueba (Wikimedia) devuelven 403 sin un header
  `User-Agent` — se agregó uno genérico a `downloadBytes()` por si algún
  otro host además de las URLs propias de Zenvia lo requiere alguna vez.

---

## 5c. Envío manual de mensaje de cumpleaños — `POST /send/birthday`

JP pidió poder mandarle a alguien un mensaje de cumpleaños por WhatsApp
apretando un botón en el dashboard de `cecmarketing` — no automático, no
disparado por cron, una persona decide cuándo.

**Por qué no reutiliza `sendChannelMessage()` (la que usa Sofía para
responder):** ese endpoint (`messaging/{channel}`, sin `/notification`)
solo funciona si el prospecto tiene conversación abierta o escribió por
WhatsApp en las últimas 24h (ventana estándar de WhatsApp Business, ver
1.4). Un mensaje de cumpleaños lo iniciamos nosotros, así que va a caer
fuera de esa ventana casi siempre. El endpoint correcto para eso es el
hermano mencionado en 1.4 y nunca antes usado:

```
POST /prospect/{prospectId}/messaging/{channel}/notification?api-key=...
Content-Type: application/json

{ "templateId": "...", "variables": {} }
```

(`variables` viaja vacío a propósito — la plantilla que JP creó no tiene
placeholder `{{1}}`, texto fijo igual para todos. Decisión explícita suya:
no vale la pena volver a someter la plantilla a revisión de Meta solo por
personalizar el nombre.)

(`operationId` no confirmado en vivo; schema `NewTemplateMessage` leído del
`swagger.json` real vía fetch — `{ templateId: string, variables: object }`
— scope `messages:transactional`. No requiere ventana de 24h porque manda
una plantilla de WhatsApp Business pre-aprobada por Meta, que es justamente
para esto.)

**Cómo se identifica al prospecto:** `sofia_conversations` en Supabase
guarda `phone_hash` (hash de un solo sentido, por privacidad), no el
teléfono en claro ni el `prospectId` — no sirve para esto. En vez de eso,
`POST /send/birthday` recibe el número de teléfono en claro (lo escribe la
persona en el dashboard) y lo resuelve a un prospecto con
`GET /prospect-by?phoneNumber=...` (confirmado presente en el
`swagger.json` real, no probado en vivo todavía).

**Body de la request:** `{ "phoneNumber": "..." }`.
Protegido con header `x-send-secret` == secret `SEND_TRIGGER_SECRET` (mismo
patrón que `CLEANUP_TRIGGER_SECRET`, ver `handleScanAndWarn`). El caller es
un endpoint de Cloudflare Pages Functions en `cecmarketing`
(`functions/api/send-birthday.js`) que el frontend del dashboard llama
directo — el secret nunca llega al navegador.

**Estado (2026-08-05): EN PRODUCCIÓN, probado en vivo con éxito.** Worker
desplegado, webhook de Zenvia registrado, plantilla "Cumpleaños" aprobada
por Meta (`key`/`BIRTHDAY_TEMPLATE_ID`: `74e35668-994e-4fb5-b891-063e578ede5b`,
sin placeholder — texto fijo, decisión de JP). Probado end-to-end contra un
número real (+50661130913) — envío exitoso, `200 ok`.

Dos bugs reales encontrados y corregidos durante la prueba en vivo, ninguno
visible solo leyendo el swagger:
1. **403 "Invalid scope... need messages:transactional"** incluso después
   de que JP agregó el scope a la API key en Zenvia y guardó — resultó ser
   caché de autorización del lado de Zenvia en ese endpoint específico
   (`GET /integration` ya reflejaba el scope nuevo, pero el endpoint de
   envío tardó ~15-20 min más en verlo). No es nada que arreglar en este
   repo, solo esperar si vuelve a pasar.
2. **400 SCHEMA_VALIDATION_FAILED: "must have required property 'key'"** —
   el body real de `NewTemplateMessage` es `{ key, parameters }`, no
   `{ templateId, variables }` como se había asumido de un resumen de IA
   del swagger.json (ver el fetch original en la sección de arriba, que
   quedó con el nombre de campo equivocado). Confirmado contra
   `GET /messaging/channels`, que expone el `key` real de cada plantilla —
   coincidía exactamente con el `BIRTHDAY_TEMPLATE_ID` que JP había dado.
   `sendTemplateMessage()` ya usa los nombres correctos.

**Después de un envío exitoso, el prospecto se transfiere a Sofía**
(`transferProspectToAgent(env, prospectId, SOFIA_AGENT_ID)`, mismo
mecanismo que ya usa `processInboundMessage()` para reclamar conversaciones
nuevas) — JP pidió que si la persona responde al mensaje de cumpleaños,
Sofía siga la conversación. Sin esto, un prospecto que ya había hablado con
CEC antes casi siempre tiene un agente humano asignado de esa conversación
previa, y el gate de "conversación de un humano, no tocar" en
`processInboundMessage()` la habría dejado en silencio. Best-effort: si la
transferencia falla, no se convierte el envío exitoso en un error de
respuesta — solo significa que la respuesta del paciente cae donde ya
estaba antes, como pasaba antes de este fix.

**No cubierto por este fix:** si ese mismo teléfono ya había escalado a un
humano *a través de Sofía* antes (`sofia_conversations.escalated=true` en
Supabase) y el `status` del prospecto en Zenvia no es `"archived"`, el gate
de "ya escalado" separado en `processInboundMessage()` sigue aplicando sin
importar quién sea el dueño actual — un mensaje de cumpleaños no lo
resetea. No se resolvió porque no está claro que deba (podría ser
intencional seguir sin tocar esas conversaciones).

Si más adelante se quiere personalizar el mensaje con el nombre, hay que
crear una nueva versión de la plantilla con `{{1}}`, volver a someterla a
Meta, y pasar `parameters: { "prospect.firstName": ... }` en vez de `{}`
(reintroduciendo un campo `name` en el body y en el formulario del
dashboard) — revisar el `key` real que Zenvia asigne al placeholder vía
`GET /messaging/channels` antes de asumir el nombre exacto.

---

## 5d. Fix: conversaciones sin escalar no quedaban etiquetadas en Zenvia

JP reportó que Sofía no está etiquetando las conversaciones. Causa: las
etiquetas de Zenvia (`addLabelToProspect()`, `POST
/prospect/{id}/as-user/label`) solo se aplicaban dentro de
`runEscalationAgility()`, llamada únicamente en la rama `if (escalated)` de
`processInboundMessage()` (y en el flujo de límite de mensajes, que también
escala). La rama `else` — donde Sofía resuelve la conversación por su
cuenta, que según el propio comentario del código es "la gran mayoría" de
los casos — llamaba a `classifyEscalationWithHaiku()` con una lista de
etiquetas vacía a propósito ("no hace falta etiqueta de Zenvia aquí"), así
que esas conversaciones sí quedaban con `procedure_interest`/`sentiment` en
Supabase, pero nunca con etiqueta en Zenvia.

**Fix:** la rama `else` ahora llama `getAvailableLabels()` y pasa la lista
real a `classifyEscalationWithHaiku()`, y aplica `addLabelToProspect()`
igual que la rama de escalación. Costo: una llamada más a Zenvia
(`getAvailableLabels`) y potencialmente otra (`addLabelToProspect`) por
cada turno no escalado — aceptable, mismo patrón que ya existía para
escalaciones.

---

## 5e. Cierre automático de conversaciones inactivas por cron

JP encontró 659 conversaciones abiertas en Zenvia, 407 de ellas inactivas
≥24h, y ninguna marcada "pending" — el botón manual de limpieza
("Cerrar conversaciones inactivas" en el dashboard, `mode: closeDirect`)
llevaba tiempo sin correrse. Causa raíz: cerrar conversaciones era 100%
manual. El cron que ya corría cada 30 min (`scheduled()`) solo ejecutaba
`closeInactiveConversations()` — fase 2 del flujo `warn` (cerrar lo que ya
fue advertido y no respondió) — pero nada usa el modo `warn` en la
práctica, así que ese cron era esencialmente un no-op.

**Fix:** `scheduled()` ahora también corre `scanAndWarn(env, ctx, {
dryRun: false, mode: "closeDirect" })` — la misma lógica que ya usaba el
botón del dashboard — cada 30 min. `CLEANUP_BATCH_LIMIT` (20 por corrida)
es de sobra para mantenerse al día una vez que el backlog existente se
vacíe (40/hora en estado estable). El backlog que ya existía cuando se
detectó el problema se vació aparte, corriendo el endpoint manualmente
varias veces (mismo mecanismo, solo que de una sola vez).

---

## 5f. Índice de conversión de Sofía — `GET /stats/conversion`

JP preguntó si hay forma de saber la tasa de conversión de Sofía. No
existía ningún dato cruzado para calcularla: `sofia_conversations` en
Supabase solo guardaba `phone_hash` (hash de un solo sentido, por
privacidad) — sin el `prospectId` real no hay forma de consultar en
Zenvia si ese prospecto terminó en venta.

**Cambios:**
- Columna nueva `sofia_conversations.prospect_id` (migración
  `add_prospect_id_to_sofia_conversations`, vía Supabase MCP) —
  `upsertConversation()` ahora la guarda en cada turno. Solo aplica hacia
  adelante desde 2026-08-05; las ~2920 filas anteriores no se pueden
  backfillear (el hash no es reversible).
- `GET /stats/conversion` (header `x-stats-secret` ==
  `STATS_TRIGGER_SECRET`): junta los `prospect_id` distintos de
  `sofia_conversations` (opcionalmente filtrados por `?since=` ISO date),
  trae todos los prospectos archivados del grupo
  (`fetchProspectsByStatus(..., "archived")`, mismo helper que ya usa la
  limpieza) y cruza cada `prospect_id` contra su `archivingReason`.
  "Convertido" = `archivingReason` en `converted` ("Venta") o
  `campaignConversion` ("Venta de campaña") — confirmado en vivo vía
  `GET /as-user/archiving-reasons`.
- El dashboard (`cecmarketing`) lo muestra en **Métricas Sofía**, tarjeta
  "Conversión real en Zenvia" — `functions/api/conversion-stats.js` hace de
  proxy (mismo patrón que `send-birthday.js`, secret nunca llega al
  navegador). *(Al implementarse vivía en Inicio, pero esa tarjeta se
  reemplazó por sentimiento en `1171471` del repo del dashboard y el
  endpoint se quedó meses sin ningún consumidor, hasta que el 2026-09-24 se
  le puso la tarjeta actual.)* La tarjeta no usa el `conversionRate` de la
  respuesta: ese ignora el `to` de la pantalla, así que cruza `detail`
  contra los `prospect_id` del rango que se está viendo.

**Limitación 1 — no es retroactivo:** el número solo tiene sentido después
de que se acumulen suficientes conversaciones nuevas; el día que se
implementó arrancó en `0/0`. Las filas anteriores a 2026-08-05 no tienen
`prospect_id` y nunca lo van a tener.

**Limitación 2 — tope de 5000, subcuenta silenciosa (2026-08-27):**
`fetchProspectsByStatus(..., "archived")` hereda el tope duro de 5000 de
`GET /prospects`, que **no soporta** `offset`/`page`/`cursor` (ver la
sección de límites de la API de Zenvia más abajo). Para `getOpenProspects()`
eso no importa —filtra por estados abiertos y se mantiene en ~925— pero el
conjunto de **archivados solo crece**, así que este tope se alcanza tarde o
temprano.

Cuando se alcanza, los prospectos que no vinieron en la respuesta se cuentan
como `sinArchivar` y **la conversión sale más baja de lo real**. La respuesta
ahora incluye `truncated: true` en ese caso para que el dashboard lo advierta
en pantalla en vez de presentar un número incompleto como si fuera exacto.

Paginar no es una opción con esta API. El arreglo de fondo sería **persistir
el `archivingReason` en Supabase** a medida que se observa (una columna en
`sofia_conversations`), de modo que el histórico se acumule donde no hay tope
y deje de depender de una consulta capada en cada llamada. No está hecho.

**Limitación 3 — Supabase cortaba en 1000 filas, ARREGLADO (2026-09-24):**
la consulta a `sofia_conversations` no paginaba. PostgREST devuelve como
mucho 1000 filas por respuesta y no avisa que truncó, así que el endpoint
juntaba los `prospect_id` de las primeras 1000 conversaciones y calculaba la
conversión sobre esa muestra, presentándola como el total.

Se vio al estrenar la tarjeta en el dashboard: `?since=2026-09-01` devolvía
`conversationsWithProspectId: 1000` cuando la tabla tenía 5081 filas con
`prospect_id` en ese rango. El número que salía — 1,2% — estaba calculado
sobre una quinta parte arbitraria.

Ahora pagina de a 1000 con `limit`/`offset` y `order=created_at.asc` (sin
`ORDER BY` el offset no garantiza páginas disjuntas), con un tope de 50
páginas como guarda. Es el mismo patrón que `fetchAllInRange` en el
dashboard, que ya había tropezado con este límite antes.

Ojo con la diferencia entre las dos limitaciones: el tope de 5000 es de la
API de Zenvia y no se puede paginar; este era de Supabase y sí.

**`detail` (2026-08-27):** la respuesta también trae `detail`, un mapa
`{ prospect_id: archivingReason }`, para que el dashboard pueda filtrar leads
individuales por resultado y no solo mostrar el agregado. Ojo: cuando
`truncated` es `true`, ese mapa marca como `sinArchivar` a prospectos que sí
podrían haber convertido — no es base confiable para filtrar hasta que se
resuelva la Limitación 2.

---

## 5g. Confiabilidad: reintentos ante fallas transitorias de Claude/Zenvia

Bug en producción reportado por JP: Sofía a veces no respondía mensajes de
**texto normal**, no solo adjuntos (ver 5b para el bug de adjuntos, que es
distinto). Causa raíz encontrada por lectura de código, sin necesidad de
reproducir en vivo: tres funciones críticas hacían un solo intento de red,
sin reintento, y cualquier falla transitoria (rate limit, sobrecarga
momentánea, timeout) se traducía en silencio total para el paciente:

1. **`callClaude()`** — si la llamada a la API de Claude fallaba, `content`
   no traía ningún bloque `type: "text"`, `rawText` quedaba en `""`, y el
   código seguía el flujo normal mandando un mensaje **vacío** a
   `sendChannelMessage()` (que tampoco lanza si Zenvia lo rechaza). La
   conversación se marcaba como procesada exitosamente aunque el paciente no
   recibió nada.
2. **`getCurrentProspectAgentId()`** y **`getProspectStatus()`** —
   fail-closed por diseño (correcto: evita que Sofía le responda encima de
   un humano, ver 1.8) pero sin ningún reintento — un solo hipo de red en
   Zenvia se trataba igual que "definitivamente hay un humano atendiendo",
   y la conversación quedaba en silencio.

**Cambios:**
- Las tres funciones ahora reintentan hasta 3 intentos totales, con espera
  corta entre intentos (400ms, 900ms — `RETRY_DELAYS_MS`). `callClaude()`
  además valida que la respuesta traiga un bloque `type: "text"` real antes
  de darla por buena, no solo que el HTTP status sea `2xx`.
- Si `callClaude()` agota los 3 intentos sin una respuesta válida, ya **no**
  se manda un reply vacío: se sigue el mismo patrón que ya existía para
  `MAX_CONVERSATION_TURNS` (mensaje de disculpa corto —
  `TECHNICAL_FAILURE_REPLIES` —, `runEscalationAgility()` con
  `escalationReason: "falla_tecnica_claude"`, y
  `transferToNextAgentInPool()`), para que un humano se entere en vez de
  que la conversación quede coja. Se loguea
  `console.error("CLAUDE_CALL_FAILED", { prospectId, attempts: 3 })` antes.
- `getCurrentProspectAgentId()` y `getProspectStatus()` mantienen el mismo
  comportamiento fail-closed de siempre después de agotar los reintentos —
  esto solo reduce falsos positivos por hipos de red, no cambia la lógica
  de seguridad de 1.8/1.9.
- Tabla nueva en Supabase, `sofia_reliability_events` (migración
  `create_sofia_reliability_events`, vía Supabase MCP): `id`, `created_at`,
  `event_type` (`claude_call_failed` | `zenvia_lookup_failed`),
  `prospect_id`, `phone_hash`, `detail`. Se inserta una fila (best-effort,
  vía `logReliabilityEvent()`, nunca bloquea ni puede ser la causa de que
  el paciente se quede sin respuesta) cada vez que se dispara el fallback
  de `callClaude()` o el fail-closed de los chequeos de Zenvia después de
  agotar reintentos — visibilidad medible en vez de depender solo de
  `wrangler tail` en vivo.

**No tocado:** `ragSearch()` (ya maneja sus fallos devolviendo `[]` sin
romper el flujo, no es parte de este bug), la dedup por `interactionId`, ni
el chequeo de `whatsapp_enabled`.

---

## 5h. `upsertConversation()` sin reintentos ni logging — conversaciones que perdían su estado de escalación en silencio

Bug reportado por JP (2026-08-20): conversaciones marcadas "Interacción
pendiente" en Zenvia que Sofía nunca vuelve a tocar (caso real: "Vivi
Hidalgo"). Investigación cruzando `sofia_whatsapp_sessions` contra
`sofia_conversations` en Supabase: **91 de 1942 sesiones de WhatsApp de los
últimos 7 días (~4.7%) tenían el historial completo guardado mediante
`saveSessionWithRetry()` pero ninguna fila correspondiente en
`sofia_conversations`.**

Causa raíz: a diferencia de toda otra escritura de este archivo
(`saveSessionWithRetry()`, `sendChannelMessage()`, `transferProspectToAgent()`,
`getCurrentProspectAgentId()`, `getProspectStatus()` — todas con reintento y
logging, ver 5g), `upsertConversation()` hacía un `fetch()` de lectura y otro
de escritura sin `try/catch`, sin revisar `.ok`, y sin ningún registro si
fallaban. Cuando la escritura fallaba (red, PostgREST, lo que sea), la
conversación perdía su estado de `escalated`/`message_count` sin dejar
ningún rastro — ni en `wrangler tail`, ni en `sofia_reliability_events`.

**Importante — esto explica la pérdida de estado, no necesariamente por qué
el mensaje no llegó al paciente.** En la rama de escalación,
`sendChannelMessageOrEscalate()` corre *antes* que `upsertConversation()` —
si el envío ya tuvo éxito, una falla posterior en `upsertConversation()` no
puede hacer que el mensaje "no llegara". El caso específico de por qué el
mensaje final de Vivi nunca apareció en el panel de Zenvia sigue bajo
investigación por separado (ver sección de envío/escalación, no esta).

**Cambios:**
- `upsertConversation()` ahora reintenta hasta 3 intentos totales (mismo
  `RETRY_DELAYS_MS` que el resto del archivo), releyendo el estado existente
  en cada intento (no solo el primero) para no pisar `escalated`/
  `message_count` con datos obsoletos si un reintento ocurre después de que
  otro request ya escribió.
- Si los 3 intentos fallan, se loguea `conversation_upsert_failed` en
  `sofia_reliability_events` (mismo patrón best-effort que el resto de
  `logReliabilityEvent()` — nunca bloquea ni puede ser la causa de que el
  paciente se quede sin respuesta, porque esta función se llama al final de
  `processInboundMessage()`, después de que ya se intentó responder).

**Nota sobre `event_type` en `sofia_reliability_events`:** la lista en 5g
(`claude_call_failed` | `zenvia_lookup_failed`) quedó desactualizada — hoy
también existen `send_failed`, `transfer_failed`, `inbound_message_dropped` y
`conversation_upsert_failed`. Ver cada sitio de `logReliabilityEvent(...)` en
`src/index.js` para la lista real y vigente en vez de confiar en el listado
de este README.

---

## 5j. Endpoints agregados el 2026-08-27 (teléfonos y atribución)

### `GET /stats/prospect-phones`

Exploratorio, de solo lectura. Sirvió para descubrir la estructura del objeto
Prospect de Zenvia, que no estaba documentada.

- `?shape=1` — devuelve solo los NOMBRES de campo del primer prospecto, sin
  valores. Es el modo seguro para explorar sin volcar datos personales.
- `?status=archived|followUp|unclaimed`, `?limit=N`
- Auth: `x-stats-secret` == `STATS_TRIGGER_SECRET`.

**Hallazgos de esa exploración:**

1. **El teléfono vive en `phones`**, un array de *strings* — no en
   `phoneNumber` ni ninguno de los nombres que se probaron a ciegas. Buscarlo
   mal devolvía cero teléfonos sin dar ningún error.
2. ~~**`leads` NO trae atribución publicitaria útil.**~~ **FALSO — corregido
   el 2026-12-07.** Sí la trae: además de `source`, `utmSource`, `providerKey`
   y `providerLeadId` (el teléfono), cada lead trae `campaign` con el
   identificador del anuncio, `medium: "ctwa"` y `comments` con el **texto
   completo del creativo**. Esta exploración miró solo los prospectos
   `archived`, donde los leads viejos no lo tienen; en el tráfico vivo está en
   el 56% de las pacientes nuevas. Ver 5v.
3. **El tope de 5.000 se está alcanzando hoy**: la primera llamada a
   `archived` devolvió exactamente 5000.

### `POST /sync/phones`

Rellena `sofia_conversations.phone_number` con los teléfonos de Zenvia,
cruzando por `prospect_id`. Recorre los tres estados, arma el mapa y lo
escribe con la función `sofia_set_phones` de Supabase — un solo UPDATE en vez
de miles de PATCH.

Resultado del primer corrido: **4.428 prospectos con teléfono en Zenvia,
3.376 conversaciones actualizadas** (el resto son prospectos de la clínica
que nunca hablaron con Sofía). Cobertura sobre personas: **36%**.

Devuelve `topeAlcanzado`, que dice qué estados llegaron al límite de 5.000 y
por lo tanto dejaron prospectos sin ver.

**Ya no es la vía principal:** desde el 2026-08-27 `upsertConversation` guarda
`phone_number` en cada turno (el Worker ya tenía el número en la mano — lo usa
para el hash y lo descartaba). Toda conversación nueva queda con su teléfono
sin depender de Zenvia ni del tope. Este endpoint queda solo para histórico.

**Nota de privacidad:** esto revierte, a pedido explícito del cliente, la
decisión original de guardar únicamente `phone_hash`. Ahora el teléfono de
cada paciente se almacena en claro. Protección del lado de Supabase: RLS con
lectura solo para autenticados, y escritura restringida vía SECURITY DEFINER.

---

## 5i. `POST /cleanup/retry-pending` — reintentar conversaciones "Interacción pendiente" (2026-08-20, NO probado en vivo)

Complemento del fix de 5h: arregla la escritura hacia adelante, pero no hace
nada por las conversaciones que *ya* quedaron atascadas. Este endpoint es
para esas — JP pidió explícitamente limitarlo a las que siguen dentro de la
ventana de 24h de WhatsApp y sin agente humano asignado (no todas las 91).

**Por qué no se puede hacer solo con Supabase:** `sofia_whatsapp_sessions`
únicamente guarda `phone_hash` (SHA-256, irreversible) — nunca el número de
teléfono real. Para las conversaciones huérfanas (sin fila en
`sofia_conversations`, que es donde vive `phone_number`/`prospect_id`) no
hay forma de saber a quién le pertenecen usando solo datos de Supabase.
Zenvia sí lo sabe: este endpoint escanea ahí directamente en vez de intentar
reconstruir la lista desde Supabase.

**Cómo funciona (`retryPendingConversations`):**
1. `getOpenProspects()` (prospectos con status `followUp`/`unclaimed` en el
   grupo CEC) ∩ `getRecentlyActiveProspectIds()` (actividad en las últimas 24h)
   — mismo patrón que ya usa `scanAndWarn()`, sin sweep nuevo.
2. Para cada uno, trae su propia historia de interacciones (`GET
   /prospect/{id}/interactions`, siempre chica, sin riesgo del cap de 5000) y
   se queda solo con los que la *última* interacción sigue siendo del
   paciente sin respuesta (`message.performer === "integration"`).
3. Chequea en vivo si ya hay un agente humano asignado
   (`getCurrentProspectAgentId`, fail-closed igual que en todo el resto del
   archivo) — si sí, se descarta, no se toca.
4. Los candidatos que sobreviven se reprocesan literalmente a través de
   `processInboundMessage()` — el mismo pipeline del webhook real, con
   `interactionId: "retry:" + <id original>` para no chocar con la
   deduplicación de la entrega original (que ya quedó marcada como procesada
   aunque nunca haya recibido respuesta) pero sí deduplicar dos corridas de
   este mismo endpoint entre sí. Esto es a propósito: hereda el chequeo de
   "humano ya la tiene" (re-verificado en el momento, no el del escaneo), el
   kill switch de `whatsapp_enabled`, y el fix de `upsertConversation` de
   5h — nada de esa lógica se duplica acá.

**Seguridad:** protegido con el mismo `CLEANUP_TRIGGER_SECRET` que
`scan-and-warn` (header `x-cleanup-secret`), y `dryRun` por defecto (`true`
salvo `{"dryRun": false}` explícito) — mismo motivo que `scanAndWarn`: esto
manda mensajes reales a pacientes reales, así que una corrida real tiene que
ser un opt-in explícito, nunca el default de un POST vacío. Tope de 20 por
corrida (`MAX_PENDING_RETRIES_PER_RUN`), igual que el resto de los batches de
este archivo.

**⚠️ No probado en vivo.** Escrito por Claude Code a pedido de JP
(2026-08-20) para atender el backlog de conversaciones huérfanas encontradas
en 5h, pero nunca se llamó — ni siquiera con `dryRun:true` — porque esta
sesión no tiene la `ZENVIA_API_KEY` ni acceso a `wrangler` para desplegarlo o
probarlo. **Antes de correrlo con `dryRun:false`:**
1. Desplegar y llamarlo primero con `dryRun:true` (o sin body, es el
   default) y revisar `stuckAwaitingReply`/`sampleProspectIds` a mano contra
   Zenvia — confirmar que la lista tiene sentido antes de mandar nada real.
2. Si el número parece razonable, recién ahí `{"dryRun": false}`.

**Actualización 2026-08-20 — ya probado en vivo, con más hallazgos, ver
5m.**

---

## 5q. `fetch()` sin try/catch en 4 funciones del camino de escalación — podían abortar antes de guardar `escalated=true`

Bug real: caso de microcirugía reconstructiva post-tumor (2026-08-19).
Sofía le dijo al paciente "le voy a pasar esta información al equipo" y
generó el tag `[ESCALAR]` correctamente, pero `escalated` nunca quedó
`true` en Supabase — la conversación siguió respondiendo con normalidad
varios turnos más, como si nunca hubiera escalado.

Causa: `sendChannelMessage()`, `addEscalationNote()`,
`transferProspectToAgent()` y `pickNextPoolAgent()` hacían `fetch()`
directo, sin `try/catch`. Una falla de red real (no solo un status HTTP
no-2xx, sino el `fetch()` mismo rechazando la promesa) en cualquiera de
las cuatro lanzaba una excepción no capturada que abortaba
`processInboundMessage()` **antes** de llegar a `upsertConversation()` —
la única línea que persiste `escalated`. El resto del archivo ya seguía
el patrón try/catch + reintento (ver 5g); estas cuatro eran la excepción.

**Cambios:** las cuatro ahora siguen el mismo patrón que el resto del
archivo — reintento con `RETRY_DELAYS_MS` donde aplica, nunca propagan la
excepción hacia arriba. Sin cambio de comportamiento cuando Zenvia
responde con éxito, solo cambia qué pasa cuando falla la red.

---

## 5k. `escalated=true` quedaba pegado para siempre si Zenvia nunca reportaba "archived" en el prospecto actual

Bug real: número de JP (+50661130913), escalado el 2026-07-27 y sin
ninguna actividad desde entonces pese a mensajes nuevos el 2026-08-19/20
— confirmado en vivo cruzando Supabase contra Zenvia.

Causa: el único camino para resetear `escalated` era que el `prospectId`
del mensaje **entrante actual** reportara `status: "archived"` en
Zenvia. Pero Zenvia arma un prospecto nuevo cada vez que una conversación
se cierra y el paciente vuelve a escribir — ese prospecto nuevo nunca
puede heredar el "archived" del viejo. El chequeo, tal como estaba
escrito, no se podía volver a cumplir nunca para ese número — quedaba
escalado de por vida, sin importar cuánto tiempo pasara.

**Cambios:**
- `ESCALATION_COOLDOWN_HOURS = 48` — si pasaron más de 48h desde la
  última actividad real de la conversación sin que Zenvia haya reportado
  "archived" tampoco, el siguiente mensaje entrante se trata como
  conversación nueva de todas formas (resetea `escalated`/
  `message_count`), sin depender del estado de Zenvia.
- Para saber "cuánto pasó desde la última actividad real" hacía falta un
  timestamp confiable, y no existía uno: `sofia_whatsapp_sessions.updated_at`
  solo se llenaba con el `default now()` en el INSERT — nunca se
  actualizaba en un PATCH/merge posterior (confirmado en vivo: una
  conversación de 11 turnos seguía con `created_at === updated_at`).
  `saveSessionWithRetry()` ahora lo setea explícitamente (`nowIso`) en
  sus tres caminos de escritura (insert, patch por versión, y el
  force-write de contingencia).
- `getOrCreateSession()` ahora también trae `updated_at`, y
  `processInboundMessage()` la lee **antes** del chequeo de escalación
  (se movió esa llamada más arriba en la función) para tener el dato
  disponible ahí.
- Ajuste probado en vivo: con el número de JP backdateado a mano
  (`updated_at` puesto 50h atrás para simular el cooldown), el siguiente
  "hola" resucitó la conversación correctamente.

---

## 5l. `handleWebhook()` procesaba atado al ciclo de vida de la request HTTP entrante — una desconexión de Zenvia podía cancelar la ejecución a medias

**El hallazgo más grande del 2026-08-19/20**, probablemente la causa de
fondo de la mayoría de los "Sofía no contestó" reportados ese día
(número de JP, caso Kattia Acuña Sossa, y muy probablemente varios de los
1,772+ `escalated=true` sin actividad reciente vistos ese día).

`processInboundMessage()` marca la interacción como procesada en
`SOFIA_DEDUP` como **lo primero que hace**, antes de que ocurra ningún
trabajo real (Claude, RAG, envío por Zenvia, escritura en Supabase).
`handleWebhook()` hacía `await` de todo ese trabajo — que fácilmente toma
varios segundos, más con los reintentos de 5g/5j encima — antes de
devolver el `200` a Zenvia. Eso ataba la cadena completa al ciclo de vida
de la conexión HTTP entrante.

Confirmado en vivo vía `wrangler tail`: una invocación quedó `Canceled`
(Cloudflare cortó la ejecución, probablemente porque Zenvia se cansó de
esperar el `200` y cerró la conexión), y la redelivery inmediata de esa
misma interacción cayó en `Skipping duplicate delivery` — ya estaba
marcada procesada, así que ese mensaje se perdió para siempre: sin
respuesta, sin fila en `sofia_conversations`, sin ningún evento en
`sofia_reliability_events` (una cancelación externa mata la ejecución por
fuera de cualquier `try/catch`, no hay forma de loguearla desde adentro).

**Cambio:** el loop de `processInboundMessage()` ahora corre dentro de
`ctx.waitUntil()`. El `200` se devuelve de inmediato (Zenvia nunca tiene
motivo para desconectarse antes de tiempo) y el trabajo real sigue de
fondo, inmune a qué pase con la conexión original. `handleWebhook` ahora
recibe `ctx` (antes solo `request, env`).

**⚠️ Límite real de `ctx.waitUntil()`, descubierto el mismo día en 5m:**
esto NO le da tiempo ilimitado al trabajo de fondo — Cloudflare igual
corta el `waitUntil()` si se pasa de cierta ventana después de que la
response ya se envió (visto en vivo: `waitUntil() tasks did not complete
within the allowed time... and have been cancelled`). Para un mensaje
normal de un paciente (una llamada a Claude, unos pocos a Zenvia) esto
casi nunca debería alcanzarse. Para un lote de varias conversaciones
seguidas (ver `processRetryBatch` en 5i/5m) sí es un riesgo real y
confirmado.

---

## 5m. `findPendingCandidate()` — el chequeo de "última interacción" no encontraba las conversaciones asignadas a Sofía, y lecciones reales de correr `/cleanup/retry-pending` con una lista explícita

El escaneo automático de 5i (`retryPendingConversations`) exigía que la
**última** interacción del prospecto fuera literalmente el mensaje del
paciente. Pero Sofía reclama el prospecto justo después de recibir el
mensaje (`claimPromise`, ver 2. Qué hace el Worker), y ese reclamo es su
propia interacción — "Asignado a Sofía CEC" — con timestamp posterior al
mensaje. La última interacción terminaba siendo la asignación, no el
mensaje, y el escaneo descartaba en silencio justo las conversaciones que
existía para encontrar. Confirmado en vivo: de 10 prospectos que JP
encontró atascados a mano en la vista "Interacción pendiente" de Zenvia,
el escaneo automático solo detectó 2.

**Cambios:**
- `findPendingCandidate(env, prospectId)` — función compartida, extraída
  del loop que antes vivía inline en `retryPendingConversations()`. Salta
  las interacciones sin `output.message` (asignaciones, notas, eventos de
  sistema) para encontrar la más reciente que sí tenga un mensaje real —
  solo cuenta como "esperando respuesta" si ese mensaje es del paciente
  (`performer === "integration"`); si es de un agente, ya se contestó.
- `POST /cleanup/retry-pending` ahora acepta `{"prospectIds": [...]}` en
  el body — bypasea el escaneo automático (que sigue existiendo sin ese
  campo) y chequea exactamente esos prospectos con
  `findPendingCandidate()`. Pensado para cuando un humano ya encontró
  casos atascados a mano en Zenvia y quiere reprocesarlos puntualmente.

**Lecciones reales de correrlo en vivo con los 10 prospectos de JP
(2026-08-20):**
1. **El límite de `ctx.waitUntil()` (ver 5l) es real y se activó**: el
   primer intento con los 10 juntos solo completó 6 — Cloudflare cortó el
   resto a medias. Hubo que reintentar en lotes cada vez más chicos (4,
   luego 1 a 1) hasta que todos completaron. **Recomendación:** correr
   este endpoint con listas de 3-4 prospectos por llamada, no más, hasta
   que se resuelva con una arquitectura distinta (ej. una cola en vez de
   un loop secuencial).
2. **La misma cancelación deja una marca de dedup a medio hacer**: un
   intento cortado a medias por el límite de `waitUntil()` puede alcanzar
   a escribir la key de `SOFIA_DEDUP` (`interaction:retry:<id>`) antes de
   cortarse, dejando ese reintento puntual permanentemente "duplicado"
   aunque nunca se haya completado — mismo patrón de fondo que 5l, pero
   disparado por el timeout del batch en vez de una desconexión de
   Zenvia. Se resolvió a mano con
   `wrangler kv key delete "interaction:retry:<id>" --namespace-id
   94958807d92548389718c4036ea1b178 --remote` (**el flag `--remote` es
   obligatorio** — sin él, `wrangler kv` apunta a un namespace
   local/preview vacío y dice "Value not found" aunque la key sí exista en
   producción).
3. **La ventana de 24h de WhatsApp es una regla de la plataforma, no de
   este código** — un prospecto de más de 24h sin actividad (caso
   "Marjoriecaravaca", del 2026-08-11) generó una respuesta válida en
   Supabase que **nunca llegó a Zenvia/WhatsApp**, porque fuera de esa
   ventana un mensaje libre se rechaza y solo un mensaje de plantilla
   pre-aprobada puede reabrir la conversación (mismo tema que 5c, que
   sigue sin plantilla aprobada salvo la de cumpleaños). La lista
   explícita de `prospectIds` **no filtra por esta ventana** — a
   diferencia del escaneo automático, que sí la respeta vía
   `PENDING_RETRY_WINDOW_HOURS`. Si se le pasa a mano un prospecto viejo,
   el endpoint igual va a intentar contestarle y la respuesta se va a
   perder en silencio (queda en Supabase, nunca llega al paciente) — no
   hay forma de saberlo desde la respuesta del endpoint, hay que
   confirmarlo a mano en Zenvia como se hizo acá.
4. **Dos mensajes seguidos del paciente sin respuesta entre medio** (caso
   "Edwin": "Hola" y luego "No nada", casi al mismo segundo) — el primer
   reintento solo contestó el primero; hizo falta un segundo reintento
   para que `findPendingCandidate()` encontrara el segundo mensaje, ya
   que pasó a ser "el más reciente con mensaje" una vez que el primero
   quedó contestado.

---

## 5n. Cambios al `system_prompt` de Sofía (2026-08-19/20) — viven en Supabase, no en este repo

El `system_prompt` de Sofía se edita en `sofia_config.system_prompt`
(Supabase, proyecto `wuradlaomyoxkiagqvyi`) desde el dashboard de
`cecmarketing` — no está versionado en git en ningún repo. Anotado acá
para que quede rastro de qué cambió y por qué, ya que motivó/acompañó
varios de los bugs de código de esta sección.

1. **Fotos con contenido médico** — Sofía inventaba hallazgos clínicos al
   recibir una foto sin texto (ej. "veo que la nariz se ve inflamada...",
   sin que el paciente hubiera dicho una palabra). Ahora tiene instrucción
   explícita de reconocer/validar sin diagnosticar ni describir lo que
   "ve" clínicamente.
2. **Cierre de escalación sin pregunta de seguimiento** — la regla general
   de "cerrá casi toda respuesta con una pregunta" no tenía excepción para
   los mensajes que escalan, así que Sofía seguía "indagando síntomas"
   justo después de decir que pasaba el caso al equipo médico. Ahora la
   sección "Cómo escalar" tiene una excepción explícita: el cierre de un
   mensaje que escala es de acompañamiento, no de indagación.
3. **Candidatura médica atípica** (2026-08-20, ver caso de microcirugía
   reconstructiva en 5j) — la regla de "candidatura médica → escalar"
   solo traía ejemplos de fraseo estético típico ("¿puedo operarme si
   tengo X?"). Se amplió para cubrir explícitamente casos reconstructivos,
   post-tumor, post-trauma u otros no puramente estéticos — cualquier
   pregunta sobre si SU situación particular califica, sin importar cómo
   esté redactada.

Complementa (no reemplaza) el fix de código de 5j/`mentionsHandoffPromise`
del 5h de la otra sesión: el prompt reduce cuántas veces el modelo se
olvida de escalar en primer lugar; el código atrapa los casos donde
igual se le escapa.

---

## 5o. Reasignar a un prospecto escalado de vuelta a "Sofía CEC" ahora la resume de inmediato

Pregunta real de JP (2026-08-20): en el flujo normal del equipo, un
asesor (ej. Angie) a veces reasigna una conversación de vuelta a "Sofía
CEC" a mitad de charla, para que la paciente no se quede sin respuesta
mientras el asesor no está disponible. Antes de este fix, eso **no
funcionaba** — la conversación seguía con `escalated: true` (pegajoso,
ver 5k), y los únicos dos caminos para resumir eran "Zenvia dice
`archived`" o el cooldown de 48h; ninguno de los dos aplica a una
reasignación fresca en medio de una conversación activa. El próximo
mensaje del paciente caía en el mismo "Skipping inbound message: ya está
escalado" de siempre — y peor, el self-healing de 5l/5m intentaba
retransferirla a OTRO humano por round robin, deshaciendo la reasignación
manual que el asesor acababa de hacer a propósito.

**Cambio:** dentro del chequeo de `conversationState.escalated`, ahora se
suma una tercera condición para resumir — `reassignedToSofia =
liveAgentId === SOFIA_AGENT_ID` (reusa el `liveAgentId` que ya se leyó
para el chequeo de "¿la tiene un humano?" más arriba, no es un lookup
nuevo) — junto a `archived` y el cooldown. Se chequea **antes** de la
retransferencia self-healing de 5l, así esta última nunca se ejecuta
cuando la razón real es una reasignación humana intencional. No toca los
otros dos caminos de resumir, ni el chequeo de "humano dueño" (que sigue
siendo absoluto y se evalúa antes que todo esto) — es una condición más
con OR, no un reemplazo.

---

## 5p. Dedup de webhook por KV tenía una carrera real — reemplazado por Postgres (2026-08-20)

Encontrado desde el otro lado: una auditoría de las métricas del dashboard
`cecmarketing` (sesión de Claude Code separada, revisando de dónde salen
los números de "Métricas Sofía") cruzó `sofia_conversations` contra
`sofia_whatsapp_sessions` y encontró 13 pares de filas con el mismo
`phone_hash`/`prospect_id`, creadas entre 19 y 90 milisegundos una de la
otra — imposible que sea el paciente escribiendo dos veces. En varios
pares, `last_message`/`procedure_interest` eran completamente distintos
(ej. una fila explicando qué es Ultherapy, la otra cotizando un paquete de
$1,250 — mismo número, mismo segundo): dos llamadas a Claude independientes
para lo que debió ser un solo mensaje entrante.

**Causa raíz:** la deduplicación en `processInboundMessage()` (ver sección
2) hacía `env.SOFIA_DEDUP.get(dedupKey)` → si no estaba, `.put(...)` —
Workers KV no ofrece compare-and-swap. Dos entregas concurrentes del mismo
`interactionId` (Zenvia redelivery, o la propia infraestructura de
Cloudflare) podían ambas leer "no procesado" antes de que ninguna llegara a
escribir, y las dos corrían el pipeline completo: Claude, posible doble
respuesta de WhatsApp al paciente, y `upsertConversation()` — que además,
al no tener `sofia_conversations` un constraint único en `phone_hash` (ver
sección 2, "la tabla no tiene constraint único en `phone_hash`"), terminaba
insertando dos filas en vez de una.

**Fix:** nueva tabla `sofia_interaction_dedup` (`interaction_id text
primary key`, migración aplicada al proyecto Supabase compartido) —
`claimInteraction()` hace un `INSERT` contra esa tabla antes que cualquier
otra cosa en `processInboundMessage()` (mismo punto donde vivía el chequeo
de KV, antes incluso del interruptor de emergencia); un `409` significa que
otra entrega concurrente ya ganó la carrera, y se corta ahí sin haber
llamado a Claude ni tocado Zenvia. A diferencia de KV, el `PRIMARY KEY` de
Postgres sí es atómico. Fail-open ante error de red/timeout (se procesa
igual) — perder un mensaje real de un paciente por un chequeo de dedup
demasiado estricto sería peor que un duplicado ocasional.

De paso, `upsertConversation()` ahora pide `order=created_at.asc` al leer
la fila existente por `phone_hash` — sin eso, un `phone_hash` con más de
una fila (residual de esta carrera, o cualquier caso futuro) podía recibir
el `PATCH` de cada turno sobre una fila distinta de forma no determinística,
repartiendo `escalated`/`message_count`/`sentiment` entre las dos en vez de
mantenerlos juntos.

`SOFIA_DEDUP` (KV) queda declarado en `wrangler.toml` pero sin uso en el
código — no se borró el namespace de Cloudflare por si se quiere revertir.

**Verificación:** `wrangler deploy --dry-run` (bundle limpio). No se probó
contra tráfico real concurrente (no hay forma práctica de forzar la carrera
en un test manual) — la confianza viene de que Postgres garantiza la
atomicidad de `PRIMARY KEY` por diseño, a diferencia de KV. Las 13 filas
duplicadas ya existentes en Supabase **no se tocaron** (0.2% del total,
impacto despreciable en las métricas del dashboard) — si en algún momento
se quiere limpiar ese backlog, hay que decidir a mano cuál de cada par
conservar.

---

## 5r. Links de redes sociales colgaban la invocación entera y el mensaje se perdía para siempre (2026-08-29)

JP reportó 15 conversaciones marcadas "Interacción pendiente" en Zenvia que
Sofía nunca contestó. **Dos de ellas se rastrearon de punta a punta y
confirman el mecanismo completo:**

| | Isabela | Andrea |
|---|---|---|
| prospect | `640602d8212b1300085f54e9` | `6a92eb3275288614ad606feb` |
| origen | lead de Meta | lead de Facebook |
| link en el mensaje | `instagram.com/p/DW9IL4SjCwI/` | `fb.me/5Xx1OQPLo` |
| en Zenvia se ve | "Asignado a Sofia CEC" y nada más | ídem |
| en `sofia_interaction_dedup` | sí | sí (`6a92eb32c5f28cbdd2c11a69`) |
| en `sofia_conversations` | **no existe** | **no existe** |
| sesión / evento de confiabilidad | **ninguno** | **ninguno** |

La fila en `sofia_interaction_dedup` prueba que el webhook **sí llegó** y que
`claimInteraction()` lo marcó como procesado. El "Asignado a Sofia CEC" en
Zenvia prueba que `transferProspectToAgent()` alcanzó a correr. Después,
nada.

**Causa:** en `fetchLinkTextSnippet()` el `clearTimeout` estaba en el
`finally` **interno**, o sea que el temporizador de 6s se desarmaba apenas
llegaban los *headers*. El `await res.text()` posterior leía el cuerpo sin
ningún límite y sin señal de abort armada. Instagram y Facebook mandan
headers al instante y después no cierran el cuerpo → la invocación quedaba
colgada hasta que la plataforma la mataba, fuera de todo `try/catch`.

**Por qué se perdía para siempre:** `claimInteraction()` marca *antes* de
procesar, así que toda redistribución posterior de Zenvia para ese mismo
`interactionId` choca contra el 409 y se descarta. Es la misma familia de
falla que 5k documentó para las cancelaciones — `ctx.waitUntil()` arregló
*esa* causa de muerte, pero no esta, que es un cuelgue real. Por eso los dos
casos son del 29/08, posteriores al arreglo del 20/08.

**Cambios:**
- El `clearTimeout` pasó al `finally` externo: los 6s ahora cubren
  fetch **y** lectura del cuerpo. Verificado contra un servidor local que
  manda headers y nunca cierra el cuerpo: el patrón viejo se colgaba
  indefinidamente, el nuevo aborta a los ~1.5s (probado con límite de 1.5s).
- `SKIP_LINK_HOSTS` — instagram, facebook, fb.me, m.me, wa.me, threads,
  tiktok, x/twitter, linkedin no se abren nunca. Todas están detrás de login
  o renderizan por JS, así que sólo devolvían un cascarón que igual se
  descartaba. Y en un lead de Meta el texto del anuncio ya viene íntegro en
  el cuerpo del mensaje, así que abrir la URL del anuncio no aporta nada.
- El `catch` de `handleWebhook` ahora registra `inbound_processing_threw` en
  `sofia_reliability_events`. Antes era `console.error` solamente: si algo
  lanzaba ahí, se llevaba el mensaje del paciente y no quedaba rastro salvo
  que alguien estuviera mirando `wrangler tail` en ese instante.

**Lo que NO cierra este arreglo (pendiente, ver sección 6):**
`claimInteraction()` sigue marcando antes de procesar. Se tapó el cuelgue
conocido, pero cualquier otra muerte inesperada de la invocación (límite de
CPU, límite de subrequests) sigue produciendo pérdida permanente. El arreglo
de fondo es marcar `completed_at` recién al terminar y permitir reprocesar
las filas que quedaron sin completar — requiere migración y hay que cuidar
que no produzca respuestas duplicadas.

**Sin explicar todavía:** los casos donde Sofía sí venía contestando y se
perdió un mensaje posterior sin link (ej. "Mily Huertas", "Abigail"). El
gatillo ahí fue otro; hace falta `wrangler tail` en el momento o el arreglo
de fondo de `claimInteraction()` para descartarlo.

---

## 6. Cosas a tener en cuenta / próximos pasos

- **El group ID, los IDs de agentes y el channel de WhatsApp están
  hardcodeados** en `src/index.js` (no son secretos, son config específica
  del CEC en Zenvia). Si cambian los agentes del equipo o se agrega alguno
  nuevo, hay que actualizar el array `HUMAN_AGENTS` a mano.
- ~~El round robin de escalación es un placeholder simple...~~ **Ya no** —
  desde `pickNextPoolAgent()` usa `sofia_config.escalation_round_robin_index`
  en Supabase como contador persistente entre requests (fixed order Adrian
  → Angie → Ingrid → Jordan → Adrian...). Ver 5j para el hardening de
  reintentos de esa función.
- La cuenta de Zenvia del CEC **ya tiene tráfico real de WhatsApp
  entrando** (se vio en la exploración) — cualquier prueba de este Worker en
  producción va a interactuar con esa cuenta real. Recomendado probar
  primero con `wrangler dev` + un payload de prueba armado a mano antes de
  registrar el webhook de verdad.
- Reevaluar el modelo `claude-sonnet-5` antes del 2026-08-31 (fin del precio
  promocional mencionado).

---

## 5s. El RAG mandaba 27% de contexto sin relación con la pregunta, y no había forma de saber si el caching funcionaba (2026-09-03)

Auditoría del RAG y el prompt caching, medida contra el índice y el tráfico
reales. El informe completo vive en el otro repo:
`cecmarketing/docs/AUDITORIA_RAG_CACHING_2026-09-03.html`.

### Lo que estaba mal: el umbral se calibró contra la distribución equivocada

El comentario que acompañaba a `match_threshold: 0.3` decía que "pares de
chunks NO relacionados ya promedian ~0.507 de similitud". Eso es cierto —se
verificó, da 0.5073 sobre los 5.356 pares posibles— pero **no viene al
caso**: los chunks son textos largos del mismo dominio, escritos por la
misma persona, sobre la misma clínica. Se parecen entre sí por
construcción.

La distribución que importa es **consulta↔chunk**, y una consulta de
paciente son cuatro palabras mal escritas. Nunca llega ni a 0.75.

Además, el commit que introdujo el 0.3 (`7d6ef04`) dice buscar que el
fallback del `knowledge_base` completo se active más seguido — y para eso
BAJA el umbral, que lo activa menos. La acción iba en contra del objetivo
declarado.

### Cómo se midió

Se reconstruyó la consulta de búsqueda **exactamente como la arma
`ragSearch()`** (últimos 2 mensajes del usuario concatenados), turno por
turno, sobre 400 sesiones reales de `sofia_whatsapp_sessions`: 1.148 turnos,
894 consultas únicas, de las que se muestrearon 180 estratificadas entre
primeros turnos y posteriores.

| umbral | usan RAG | sim. media de lo inyectado | del contexto inyectado, cuánto es ruido |
|---|---|---|---|
| 0.30 (antes) | 171 (95%) | 0.460 | **27%** |
| 0.45 (ahora) | 99 (55%) | 0.552 | 0% |

La distribución tiene un **valle real entre 0.40 y 0.45**: 70 consultas por
debajo de 0.40, 99 por encima de 0.45, y solo 10 en el medio. El corte
separa dos poblaciones en vez de partir una.

### Por qué el fallback no es un modo degradado

El `knowledge_base` completo contiene todo lo que contenían los chunks
—nunca menos información— y además es la rama **cacheada**: 22.700 tokens a
$0.20/MTok cuestan menos del doble que 1.400 tokens sin cachear a
$2.00/MTok. El RAG entero ahorra unos $30/mes, no es la palanca de costo
que parece: es una palanca de precisión.

Y es la red que atrapa aquello en lo que la búsqueda semántica es peor,
que son **las marcas propias del CEC**:

| consulta | similitud del chunk correcto |
|---|---|
| `Cual es el costo aprox de preserve?` (como lo escribe el paciente) | 0.352 |
| `Cuál es el costo aproximado de Preservé™?` (perfecto) | 0.446 |
| `lipopapada cuanto cuesta` | 0.390 |
| `cuánto cuesta la lipo de papada` | 0.648 |

Preservé™ tiene su propio chunk de 2.543 caracteres y **no llega a 0.45 ni
escrito perfecto**. No es problema de tildes: un embedding no tiene con qué
relacionar un nombre inventado, porque no significa nada en español. Con
0.45 esas consultas caen al `knowledge_base`, que sí lo contiene. Antes
funcionaban por accidente, porque el umbral laxo dejaba pasar el chunk en
segunda posición.

**Consecuencia práctica para quien edite la base de conocimiento:** agregar
variantes de escritura ("lipopapada" junto a "lipo de papada", los nombres
de marca con y sin tilde) es la única forma de mejorar la recuperación de
nombres propios sin cambiar de tecnología.

### Los otros dos cambios

**No se buscan los mensajes sin texto.** El literal `[mensaje sin texto]`
se origina en este archivo y ahora es la constante `PLACEHOLDER_SIN_TEXTO`,
que `ragSearch()` reusa para no buscarlo. Son 49 de 2.937 mensajes de
paciente (1,7%) sobre 1.000 sesiones. Ojo: `[transcripción de nota de
voz]: ...` SÍ trae contenido y sigue buscándose.

**`SOFIA_USAGE`.** Una línea por mensaje. Sin esto no había forma de saber
si el caching funciona, que es el modo de falla más caro que existe porque
es silencioso: basta un campo dinámico de más en el `system_prompt` para
que el caché deje de acertar, Sofía siga respondiendo bien y la factura
suba 10× sin que nada avise.

```
SOFIA_USAGE {"prospectId":"...","cache_lectura":7700,"cache_escritura":0,
             "entrada_sin_cachear":1350,"salida":180,
             "rag_chunks":4,"rag_mejor_similitud":0.58}
```

Qué mirar en `wrangler tail`:

| señal | qué significa |
|---|---|
| `cache_lectura` en 0 de forma sostenida | el caché dejó de acertar — alguien tocó el prefijo del prompt |
| `cache_escritura` alto y repetido | las entradas están venciendo antes de tiempo (ver abajo) |
| `rag_chunks: 0` de forma sostenida | el RAG está caído — buscar `RAG_FAILED` |
| `rag_chunks: 0` en ~45% de los mensajes | **esperado** con el umbral en 0.45 |
| `rag_mejor_similitud` | para revisar el umbral con tráfico real |

`ragSearch()` además dejó de tener el `catch` vacío: ahora emite
`RAG_FAILED`. Sigue fallando en silencio de cara al paciente, que es lo
correcto, pero deja rastro — si la llave de OpenAI vence, antes el RAG
quedaba apagado indefinidamente y nadie se enteraba.

### El TTL de una hora SÍ aplica — confirmado en producción, no cambiar el header

Al desplegar quedó la sospecha de que el TTL de una hora no estuviera
surtiendo efecto: `callClaude()` manda el header beta
`prompt-caching-2024-07-31`, mientras que el endpoint equivalente del
dashboard usa `extended-cache-ttl-2025-04-11` para pedir lo mismo. Si las
entradas estuvieran venciendo a los 5 minutos, serían ~$101/mes.

**La sospecha era infundada.** Primeros tres mensajes reales después del
deploy del 2026-09-03, leídos con `wrangler tail`:

```
cache_lectura  11484 | cache_escritura 0 | sin_cachear 1430 | rag_chunks 6 | mejor_sim 0.661
cache_lectura  46099 | cache_escritura 0 | sin_cachear  655 | rag_chunks 0 | mejor_sim —
cache_lectura  46099 | cache_escritura 0 | sin_cachear   51 | rag_chunks 0 | mejor_sim —
```

103.682 tokens leídos del caché y **cero escrituras**. El caché está
acertando en todos los mensajes: el TTL de una hora funciona con el header
que ya está. **No cambiar `prompt-caching-2024-07-31` por
`extended-cache-ttl-2025-04-11` "por consistencia" con el otro repo** — no
haría falta, y tocar el header es tocar el caching, que es lo que está bien.

De paso, esas tres líneas confirman lo otro: el deploy está vivo
(`SOFIA_USAGE` no existía antes) y el umbral se comporta como se diseñó —
la consulta con `mejor_sim 0.661` usó fragmentos, y las dos sin coincidencia
clara cayeron al `knowledge_base` completo.

### La trampa del caché: NO cachear los fragmentos del RAG

Revisado el 2026-09-04, con los tokens que reporta la propia API en vez de
estimados. Primero, la corrección: el ratio real de este corpus es **2,31
caracteres por token**, no 3,6 — el español con markdown y marcas como
"Preservé™" o "HArmonyCA™" se fragmenta mucho más. Las cifras de tokens de la
sección anterior estaban un 38% por debajo. Las reales:

| bloque | caracteres | tokens reales |
|---|---:|---:|
| `system_prompt` | 27.842 | 11.484 |
| knowledge_base completo | 81.676 | 34.615 |
| sección 6 (promociones) | 4.463 | 2.085 |

**A dónde se va la factura (~$166/mes):**

| | |
|---|---:|
| fragmentos del RAG (sin cachear) | $50,5 — 30% |
| `system_prompt` (cacheado, todos los mensajes) | $39,8 — 24% |
| knowledge_base completo (cacheado, 31% del tráfico) | $37,2 — 22% |
| salida | $20,8 — 13% |
| historial + hora (sin cachear) | $12,5 — 8% |
| bloque de promociones | $5,0 — 3% |

**El prompt caching ahorra $738/mes (84%)** — sin él la factura sería $883.
**El RAG ahorra $27/mes (16%).** Son dos escalas distintas: si alguien
propone quitar el RAG para ahorrar, el número es $27; si alguien toca el
caching sin querer, son $738.

**La trampa.** El bloque de fragmentos es el único grande sin `cache_control`,
y es tentador "unificarlo" con los otros, que llevan `ttl: "1h"`. Sobre 12.519
consultas reales solo el 26% se repite, así que el 74% pagaría escritura:

```
hoy, sin cachear ........ 1.00x   <- lo correcto
con ttl "1h" ............ 1.50x   <- +$25/mes
con ttl 5min ............ 0.95x   <- 5% mejor, no vale la complejidad
```

Copiar el `"1h"` de los bloques de arriba parece consistencia y es un 50% más
caro sobre la línea más cara de la factura.

**Y no bajar `match_count` de 6 a 4** para ahorrar: los fragmentos 5 y 6 no
son ruido. La similitud cae de 0,602 en el #1 a 0,529 en el #6 — apenas
0,094. Se perdería contexto bueno en el 81% de las consultas por $17/mes. Lo
seguro es el corte relativo (descartar lo que esté >0,12 bajo el mejor), que
solo se activa en el 19% de los casos.

**El umbral tampoco es palanca de costo.** Moverlo de 0,45 a 0,42 ahorraría
$1,80/mes. Ese número se fija solo por calidad.

### Qué vigilar

**El fallback pasó del 5% al 45% del tráfico.** Con 22.700 tokens el modelo
tiene que encontrar la respuesta ahí dentro. El riesgo de dilución es bajo
con Sonnet 5 y la rama ya estaba probada en producción, pero conviene leer
conversaciones reales los primeros días. `rag_chunks: 0` marca exactamente
cuáles tomaron esa rama.

---

## 5t. Sofía negaba tratamientos que sí están en la base — el índice de tratamientos (2026-09-11)

Caso real, prospecto `6aa4ad2abf80962160d6039b`: la paciente escribió
"¿Cuánto cuestan tus servicios?" y después "Para la técnica preserve". Sofía
contestó "No tengo confirmada esa información específica sobre la técnica
Preserve". El fragmento de Preservé™ existe y describe la técnica completa.

### Por qué

`ragSearch()` busca con los dos últimos mensajes juntos, y las palabras de
precio se llevaron la búsqueda. Repetida con el mismo texto y la misma
función:

| fragmento | similitud |
|---|---|
| sección 6 — Limpieza facial | 0,480 |
| sección 7 — Precios y pagos | 0,458 |
| sección 6 — OxyGeneo | 0,453 |
| Preservé™ | fuera de los 8 primeros |

Como hubo fragmentos, no llegó el `knowledge_base` completo, que sí lo tiene.
El resto lo hizo la regla del `system_prompt` que pide verificar "que alguno
de los fragmentos mencione LITERALMENTE el procedimiento" y, si no, responder
que no está confirmado. No es por la tilde: el 2026-09-08 falló igual con
"preservé".

Es el mismo problema que el de las promociones (5s): el RAG, al enfocar, le
quita a Sofía la evidencia de que algo existe.

**Magnitud:** 267 respuestas "no lo tengo confirmado" en 30 días. De esas, 65
nombran un tratamiento que está en la base: Ultherapy 16, Preservé 8, Trilipo
8, ADN de salmón 8, Radiesse 7, ácido hialurónico 5, NCTF 4, Liftera 4, y
otros. El resto son preguntas sin nombre ("precio") o cosas que la base no
tiene (IgniteRF, Smooth Eyes, Fotona): eso no lo arregla este cambio, son
huecos de la base o negativos que faltan en la sección 5.22.

### Qué cambió

- **`indexarTratamientos()`** lee las secciones 4 y 5 y devuelve cada
  tratamiento con su ficha: 80 hoy. Usa el mismo corte que `reindex.js`, y
  está verificado que las 80 fichas son idénticas a un fragmento guardado.
- **`construirCatalogo()`**: la lista de nombres va siempre en la rama del RAG,
  en un bloque cacheado antes de las promociones. Mide 3.291 caracteres, unos
  1.425 tokens: **≈ $3,40/mes**, proporcional al bloque de promociones
  ($5,0/mes por 2.085 tokens, misma rama y mismo caché). Le dice a Sofía que
  lo que está en la lista existe aunque no esté en los fragmentos, y que
  "no lo tengo confirmado" queda solo para lo que no está.
- **`sumarFichasNombradas()`**: si el paciente nombra un tratamiento (sin
  tildes ni ™/®) y el RAG no trajo su ficha, la suma en lugar del fragmento
  de menor similitud. Como mucho dos, tope `MAX_FRAGMENTOS` (6). En una
  muestra de 200 turnos recientes pasó en el 2% y agregó 8 caracteres por
  mensaje en promedio: **≈ $0,11/mes**. A veces resta, porque la ficha es más
  corta que el fragmento que sale.
- `SOFIA_USAGE` suma `fichas_nombradas`, con los nombres que se agregaron.

No se tocó el `system_prompt`.

### Límites conocidos

- Se reconoce el nombre entero. "Mia" solo no suma la ficha de Mia® Femtech™,
  porque chocaría con "mía". Las faltas de ortografía ("Maxtopexia") tampoco,
  pero ahí el índice sí le permite a Sofía reconocer el tratamiento.
- Un nombre que es también una palabra común suma una ficha de más ("hola soy
  Lili" trae la de Lili®). El costo es un fragmento cambiado, nada más.
- Si alguien renumera las secciones 4 y 5, el índice desaparece. Queda el
  rastro `CATALOGO_NO_EXTRAIDO` en `wrangler tail`.

---

## 5u. Sofía habló de "esta promoción" de Trilipo con la lista de promociones delante (2026-09-13)

Caso real, sesión `05de7761-d882-4062-89e7-59f9af8e6469`, 13/09 a las 10:55,
con la versión `c12bd038` ya desplegada (la de 5t, que trae el bloque de
promociones de 5s):

1. Paciente: "¿Cuánto cuesta el tratamiento de Trilipo?"
2. Sofía: "Antes de darle el precio, cuénteme: ¿qué zona le gustaría tratar…?"
3. Paciente: "La zona del abdomen es la que me gustaría"
4. Sofía: "Sobre el precio específico de **esta promoción**, no lo tengo
   confirmado…"

Trilipo no tiene promoción. Lo reportó el equipo con una captura: "recuerde
que no hay promo".

### Por qué

El bloque de promociones decía qué no afirmar ("no le ofrezcas precio
promocional ni le digas que hay una promoción para él"), pero el
`system_prompt` tiene un guion para los tratamientos en promoción: primero
indagar la zona, después dar el precio promocional. Sofía lo arrancó en el
paso 2 ("antes de darle el precio") y lo cerró en el 4 con "esta promoción".
Nada le decía que el guion entero es solo para lo que está en la lista.

**Magnitud** — respuestas sobre Trilipo que hablaron de promociones, del
04/09 al 14/09:

| tipo | respuestas |
|---|---|
| dicen bien que no tiene promoción | 21 |
| "no lo tengo con precio de promoción confirmado" (da a entender que existe) | 4 |
| inventan la promoción | 1 |
| otras | 4 |
| **total** | **30** |

Ese mismo 13/09 una respuesta sobre Botox dijo "este mes de agosto" con la
lista de septiembre delante. "Agosto" no aparece ni en el `system_prompt` ni
en el `knowledge_base`.

### Qué cambió

`INSTRUCCIONES_PROMOCIONES` reemplaza las dos líneas que iban arriba de la
lista. Mismo texto en `cecmarketing/functions/api/chat.js`. Agrega:

- que un tratamiento que no está en la lista, ni solo ni dentro de un
  paquete, no tiene promoción;
- que no se hable de "esta promoción" ni se diga que la promoción "no está
  confirmada";
- que el guion de indagar y dar el precio promocional es solo para lo que
  está en la lista;
- que si piden el precio de otro tratamiento se sigan las reglas normales,
  sin mencionar promociones;
- que el mes es el del encabezado de la lista.

No se tocó el `system_prompt` ni la base. El bloque sigue cacheado; crece unos
200 tokens, o sea centavos al mes.

### Cómo comprobar que funcionó

No se pudo probar antes del deploy: en esta máquina no está la clave de
Anthropic ni `SOFIA_CHAT_SECRET`. Después del deploy, repetir la medición de
arriba sobre los días nuevos:

```sql
with r as (
  select m->>'content' c from sofia_whatsapp_sessions s, jsonb_array_elements(s.messages) m
  where s.updated_at > '<fecha del deploy>' and m->>'role'='assistant'
    and m->>'content' ilike '%trilipo%' and m->>'content' ilike '%promoci%')
select count(*) total,
  count(*) filter (where c ~* 'no (lo )?tengo (con precio de promoci|confirmado dentro de las promoci|entre las promoci|una promoción vigente para confirmar)') ambiguas,
  count(*) filter (where c ~* '(de|en) esta promoci|la promoción de (este|trilipo)') inventa
from r;
```

### Límites conocidos

- **El prompt no es un candado.** Si vuelve a pasar, el paso siguiente es un
  control sobre la respuesta, como `FOLLOWUP_CLAIM` en los seguimientos: una
  respuesta que habla de una promoción sin nombrar nada de la sección 6.
- **Solo cubre la rama del RAG.** En la del respaldo (sin fragmentos, o un
  "[mensaje sin texto]" solo) Sofía ve la sección 6 dentro del
  `knowledge_base` completo, sin estas instrucciones. El 08/09 (sesión
  `73fcd6fc`), después de un "[mensaje sin texto]", ofreció Morpheus Burst Deep
  Corporal a $600 por área o $1.650 por tres sesiones: no está en la sección 6,
  ni en el resto de la base, ni en el `system_prompt`. No se sabe en qué rama
  pasó.

---

## 5v. Atribución de anuncios — paso 0: ver el paquete crudo de Zenvia (2026-10-06)

**TEMPORAL Y DE DIAGNÓSTICO.** Esto no es una función del producto: es una
pregunta que no se puede contestar de otra forma. Apenas esté contestada, se
quita o se convierte en la lectura real del campo.

### Qué se quiere saber y por qué

Meta optimiza las campañas de clic-a-WhatsApp con lo que uno le reporta. Hoy lo
único que le llega es "alguien abrió una conversación", así que optimiza hacia
gente que conversa y no compra. Para poder decirle "**esta** persona compró"
hace falta el `ctwa_clid`: el identificador que Meta le pega a quien hace clic
en el anuncio y que viaja en un objeto `referral` junto al **primer** mensaje
de esa conversación.

De la cadena completa ya tenemos dos de cuatro piezas construidas:

| Pieza | Estado |
|---|---|
| Capturar el `ctwa_clid` | **Desconocido** — esto es lo que mide el paso 0 |
| Guardarlo pegado al prospecto | Falta (ver la trampa de abajo) |
| Saber quién compró | **Ya está** — `handleConversionStats` |
| Mandarle el evento a Meta | Falta; `META_ACCESS_TOKEN` ya existe en Pages |

### Por qué no lo sabemos ya

`extractInboundFromInteraction()` lee **seis campos** de lo que manda Zenvia y
bota el resto sin abrirlo. En toda la vida del Worker nadie ha visto el paquete
completo.

Lo que sí sabemos: Zenvia **recibe** el contexto del anuncio, porque pega un
bloque `Source: Meta - ID:...` dentro del **texto** del primer mensaje (ver el
bug de atribución del 2026-07-27 en la sección 2). Lo que no sabemos es si
además lo reenvía como campo.

### Cómo se captura

`capturarPayloadDeAnuncio()`, llamada desde `handleWebhook()` **dentro del
`ctx.waitUntil`** — el ack a Zenvia ya salió, así que no le suma latencia (ver
5l para por qué eso importa). Guarda en `sofia_reliability_events`:

- `ctwa_payload_anuncio` — cuando el paquete trae el bloque `Source: Meta` **o**
  cualquiera de los nombres de campo de Meta (`referral`, `ctwa_clid`,
  `source_id`, `ad_id`…). Son **dos redes**: si Zenvia reenvía el dato
  estructurado *sin* el bloque de texto —que es justo el caso que interesa— una
  sola red se lo perdería.
- `ctwa_payload_muestra` — **2% ciego de todo el tráfico**, venga o no de
  anuncio. Es la guarda contra el error más probable del diagnóstico: que las
  dos redes estén mal pensadas, capturemos cero, y leamos ese cero como "Zenvia
  no lo manda" cuando era "no supimos buscarlo".

Paquetes de más de 12.000 caracteres se guardan recortados pero envueltos en un
JSON válido y marcado (`__truncado`), no como cadena rota.

### Cómo se lee — `GET /stats/ctwa-shape`

Auth: `x-stats-secret` == `STATS_TRIGGER_SECRET`.

- `?desde=ISO` — ventana (por defecto, 3 días).
- `?crudo=1` — devuelve los paquetes completos. **Traen mensaje y teléfono de
  la paciente**, por eso hay que pedirlo a propósito; el default devuelve solo
  nombres de campo, igual que el `?shape=1` de `/stats/prospect-phones`.

Devuelve un `veredicto` **escrito**, no deducido, porque quien lo abre no tiene
por qué interpretar un arreglo vacío. En particular: **cero filas no significa
"no llega"** — puede ser que no hubo tráfico de anuncios en la ventana. Eso se
contrasta contra `messagingStarted` de `/api/meta-metrics` en el dashboard, que
es el conteo que da Meta de conversaciones iniciadas desde anuncios.

### El primer mes no midió nada (2026-10-06 → 2026-11-05)

La captura estuvo un mes escribiendo en una puerta cerrada. `event_type` tiene
un CHECK en `sofia_reliability_events` y los dos tipos de acá nunca se
agregaron a esa lista, así que Postgres rechazó **todos** los inserts. Y
`logReliabilityEvent()` no miraba `res.ok`, de modo que el rechazo no dejó
rastro en ninguna parte.

Cero filas `ctwa_*` en todo ese mes, cuando la muestra ciega del 2% sobre unas
7.000 conversaciones mensuales tenía que dar unas 140.

Arreglado el 2026-11-05 por los dos lados: la migración
`20261105140000_admitir_los_eventos_de_atribucion.sql` en `cecmarketing`, y
`logReliabilityEvent()` acá, que ahora avisa cuando el insert no entra.

**La señal de que el instrumento está roto, y no de que no hay datos, es la
muestra de control en cero**: esa dispara con o sin anuncios. Si este
diagnóstico vuelve a dar cero alguna vez, mirar primero el control — la
lectura "Zenvia no lo manda" solo vale si el control trae filas.

### Lo que contestó el diagnóstico (2026-12-07)

**El `ctwa_clid` no llega nunca; el anuncio sí.** En 2.254 paquetes no hay un
solo `referral`, `ctwa_clid`, `ad_id`, `campaign_id` ni bloque `Source: Meta`:
por eso `ctwa_payload_anuncio` tiene cero filas en toda su vida y todo lo que
existe salió de la muestra ciega del 2% — la guarda funcionó, la red no.

Lo que sí viene, en `prospect.leads[]`:

```
created: "2026-12-07T05:22:23.608Z"   ← fecha del clic
source: "WHATSAPP" | "FACEBOOK" | "INSTAGRAM" | "TIKTOK"
campaign: "52538180436987"            ← identificador del anuncio
medium: "ctwa" | "tiktok"
comments: "<nombre de la página> - <texto completo del anuncio>"
```

Sobre 401 pacientes nuevas tomadas al azar en su primer contacto (5 nov – 7
dic 2026, 1 de cada 16): 55,9% llega por anuncio de Meta de clic-a-WhatsApp,
20,7% por Messenger, 18,2% por WhatsApp sin ningún dato de origen, 3,7% por
Instagram y 0,5% por anuncio de TikTok. De Google Ads no hay rastro. Los
identificadores de 13 y 14 dígitos **sí resuelven** en la cuenta de Arweb a
nivel anuncio (25 de 25 probados); los de 18 dígitos (`120…`, 12% de los
clics) son de la cuenta propia del CEC, que no es consultable por MCP.

Dos trampas, las dos medidas:

- **`leads` viene del más viejo al más nuevo.** Leer `leads[0]` devuelve el
  primer anuncio que trajo a esa persona alguna vez: hay paquetes con 22 leads
  y casos con el lead a 21 meses del mensaje. Se toma el más nuevo
  (`leadVigente()`) y solo dentro de `VENTANA_ANUNCIO_HORAS`.
- **El texto falta en una minoría.** 39 de 1.270 leads de anuncio terminan en
  `undefined`, y TikTok manda identificador sin texto nunca. Sin texto no hay
  nota: un identificador no le dice a Sofía qué tratamiento es.

Esto es lo que lee `anuncioDelProspecto()` y lo que `conNotaDeAnuncio()` le
pega al último mensaje de la paciente mientras todavía no se sepa el
tratamiento. Guardarlo por paciente —y volver censo la atribución— todavía
no está: necesita una migración y la trampa de abajo.

### La trampa para cuando toque guardarlo

El `ctwa_clid` llega **solo en el primer mensaje** de la conversación. Si se
escribe en `upsertConversation()` como un campo normal, el segundo turno lo
pisa con `null` y se pierde. Hay que usar el patrón de `patient_name`:
escribir solo si viene, nunca pisar con vacío.

### Decisiones ya tomadas para las fases siguientes

- **Dos eventos, no uno.** "Calificado" al pasar el caso al equipo (cae dentro
  de la ventana de atribución de 7 días del `ctwa_clid`, y es el que de verdad
  entrena a Meta) y "venta" cuando Zenvia archiva como convertido. El ciclo de
  venta del CEC es más largo que 7 días, así que mandar solo la venta dejaría
  fuera buena parte.
- **"Agendó" no entra en la primera versión.** Hoy la cita solo se cuenta a
  mano, leyendo el tramo del asesor con un día de retraso. Las frases de cierre
  son formulaicas, así que detectarlas es una fase posterior plausible — pero
  no se le promete a Meta un evento que todavía no se produce solo.
- **Va solo en este repo.** El chat web no tiene clic de anuncio, así que es
  excepción deliberada a la regla de replicar los cambios de comportamiento en
  `cecmarketing/functions/api/chat.js`.
- Al dashboard hay que pedirle los insights de Meta a `level=ad`, no
  `level=campaign` como hoy, para tener IDs de anuncio.

## 5w. "Respondido" no era "entregado" — `GET /stats/entregas` (2026-12-17)

El equipo avisó de que "los mensajes no salen". Desde el Worker **todo se veía
sano**: cero errores en tres días, Zenvia aceptando cada envío, un solo
`send_failed` en 21 días, y las 185 conversaciones de las últimas 12 horas
terminando con una respuesta de Sofía.

Lo resolvió una captura del panel de Zenvia: el mensaje de Sofía con el **reloj
de "pendiente"** al lado, y el aviso de Zenvia diciendo *"24 horas restantes en
esta sesión"*. O sea, la ventana de WhatsApp estaba ABIERTA y aun así no se
entregaba. **Zenvia acepta el POST y la entrega se traba después**, en un punto
que este Worker no miraba.

### Por qué no se veía

`sendChannelMessage()` comprueba que la respuesta del POST sea `ok`. Eso
significa *"Zenvia lo recibió"*, no *"la paciente lo tiene"*. Lo segundo consta
únicamente en `output.message.delivered` de cada interacción, y no lo leía
nadie:

- `buscarRespuestaHumana()` toma el primer mensaje saliente posterior al
  traspaso y con eso llena `respondido_en` / `respondido_por`. **Un mensaje de
  asesor que WhatsApp nunca entregó se cuenta como "respondido", con su hora.**
  Todos los tiempos de respuesta de las auditorías anteriores incluyen mensajes
  que pueden no haber llegado.
- El hilo de `/stats/handoff-threads` armaba cada mensaje con
  `cuando / de / es_asesor / despues_del_traspaso / texto` y botaba el resto.
  Ahora lleva también `entregado`.

### El grupo de control, que es la parte que importa

No sabemos si Zenvia mantiene `delivered` al día: **en el paquete entrante de un
webhook viene en `false` hasta para los mensajes DE la paciente**, donde no
significa nada. Por eso el endpoint no se cree el campo.

Mide aparte los mensajes salientes a los que la paciente **contestó después**:
ésos llegaron, lo prueba la respuesta. Si en ese grupo `delivered` sale `true`,
el campo sirve y el resto de la cuenta vale; si sale `false`, el campo no sirve
en esta cuenta y la respuesta **lo dice**, en vez de reportar una avería que
nadie podría confirmar. Con menos de 10 casos probados no se concluye nada.

### Uso

```
GET /stats/entregas?horas=4&lote=0
x-stats-secret: $STATS_TRIGGER_SECRET
```

`horas` de 1 a 48 (por defecto 4). Sale en lotes de 20 hilos por lo mismo que
`/stats/handoff-threads`: cada hilo cuesta un subrequest a Zenvia. Solo lectura
— no escribe en Supabase, no le escribe a nadie y no transfiere.

Devuelve `control_de_confiabilidad` (con su veredicto en palabras),
`salientes_por_quien` (Sofía contra asesores, que es la comparación que el
equipo pidió), `salientes_por_canal` y hasta 15 `ejemplos_pendientes` con
`prospect_id` y hora — que es justo lo que Zenvia pide para rastrear un caso.

### Lo medido ese día, sin el endpoint

Con el proxy de "la paciente volvió a escribir", ventana 12:00–16:00 contra los
8 días anteriores: WhatsApp **55%** contra un piso de 67% y un techo de 81%;
Facebook **0 de 5** contra 33–67%. Degradado en los **dos** canales a la vez, lo
que apunta a Zenvia y no a Meta. Zenvia no declaró incidente ese día. No fue
caída total: a las 16:05 todavía había pacientes recibiendo y contestando.
