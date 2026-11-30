# Nuvasto Pedidos · laboratorio local sin consumo D1 remoto

Base: v110 DEV aprobada. Esta rama no se debe fusionar a develop/main ni disparar despliegues mientras la cuota remota esté bloqueada. No usar datos comerciales reales. No usar claves Gemini ni Cloudflare.

## Arranque (Node 22+, dos terminales, dentro de professional)

Terminal 1:
```sh
npm install --no-audit --no-fund --ignore-scripts
npm run dev:local
```

Terminal 2:
```sh
npm run verify
npm run qa:local
# Opcional: QA de interfaz real, con motores instalados localmente.
npm install --no-save --package-lock=false playwright@1.56.1
npx playwright install chromium webkit
npm run qa:local:browser
```

El servidor local escucha exclusivamente en http://127.0.0.1:8787. La prueba comprueba el marcador /_local/ready antes de sembrar. Los datos D1/R2 emulados persisten en .wrangler/local-only (ignorados por Git). La identidad e2e@nuvasto.dev es sintética; el runner genera una contraseña aleatoria para cada ejecución y no la imprime. La rutina QA puede revocar sesiones del usuario sintético local; no usarla contra datos reales. La prueba de navegador realiza el acceso automáticamente.

La configuración tiene IDs ficticios, no tiene cuenta, cron ni rutas públicas, y obliga a --local; el entrypoint filtra las variables de entorno y no proporciona una clave Gemini. Las llamadas a IA externa no se prueban aquí. Las pruebas remotas existentes solo admiten el origen DEV exacto; el opt-in local exige loopback exacto y marcador. No usar los comandos deploy, dev:cloud, canary:develop:ai ni export remoto para esta etapa.

## Gates
- Ejecución completa de Worker/workerd, D1/R2 locales y WebKit/Chromium pendiente: no inferir PASS del código.
- No se han creado recursos cloud ni ejecutado CI adicional por publicar esta rama.
- Medir consultas con EXPLAIN QUERY PLAN y fixtures locales antes de liberar cambios funcionales. Atribuir consumo remoto por base cuando exista evidencia y presupuesto.
- El simulador local no garantiza latencia cloud ni el comportamiento físico del iPhone.
