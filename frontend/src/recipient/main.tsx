import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { RecipientApp, type ShareState } from "./RecipientApp";
import "@/index.css";

// The server replaces <!--signal:share--> in recipient.html with this state.
declare global {
  interface Window { SHARE?: ShareState }
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <RecipientApp share={window.SHARE ?? { id: "", name: "Shared folder", authenticated: false }} />
  </StrictMode>
);
