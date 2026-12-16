import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "leaflet/dist/leaflet.css";
import "../../shared/ui/kentbag.css";
import "../../shared/ui/mobile.css";
import "../../shared/ui/oltu.css";
import "../../shared/ui/phone-oltu.css";
import { App } from "./App.tsx";
import { applyTextSize } from "./textSize.ts";

applyTextSize();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
