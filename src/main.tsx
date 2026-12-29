import React from "react";
import ReactDOM from "react-dom/client";
import { App } from "./App";
import { homeApi } from "./api";
import { SubtitleCatalogContext } from "./subtitles";
import "./styles.css";

const root = ReactDOM.createRoot(document.getElementById("root")!);

// Resolve the local catalog before App registers its CLI readiness listener.
async function start() {
  try {
    const catalog = await homeApi.subtitleCatalog();
    root.render(
      <React.StrictMode>
        <SubtitleCatalogContext.Provider value={catalog}>
          <App />
        </SubtitleCatalogContext.Provider>
      </React.StrictMode>
    );
  } catch (error) {
    root.render(<div role="alert">
      <p>Could not load subtitle presets. {String(error)}</p>
      <button type="button" onClick={start}>Retry</button>
    </div>);
  }
}
void start();
