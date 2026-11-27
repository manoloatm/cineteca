# 🎬 CineTeca

Web personal de películas: explora el catálogo de TMDB, marca lo que has visto, lo que te gusta o no y lo que quieres ver después, y pide recomendaciones a la IA que prefieras (Claude, ChatGPT, Gemini, OpenRouter u Ollama) según tu estado de ánimo.

- Funciona en el móvil y en el PC (se puede «Añadir a pantalla de inicio»).
- Filtros por género, año o década, director y actor/actriz, combinables.
- Buscador por título, actor, director o género.
- Ficha con reparto, tráiler y dónde verla en España.
- Sincronización entre dispositivos usando un **repositorio privado de GitHub** (archivo `cineteca-data.json`).

## Puesta en marcha

1. Clave gratuita de TMDB: https://www.themoviedb.org/settings/api
2. API key de la IA que quieras usar (Ajustes ⚙️).
3. Sincronización (☁️): crea un token *fine-grained* en https://github.com/settings/personal-access-tokens/new con acceso solo al repo de datos privado y permiso **Contents: Read and write**. En cada dispositivo nuevo basta con pegar ese token.

Las claves solo viven en tu navegador y en tu repositorio privado; las llamadas a TMDB y a la IA salen directamente de tu navegador.

Esta aplicación usa la API de TMDB, pero no está avalada ni certificada por TMDB.
