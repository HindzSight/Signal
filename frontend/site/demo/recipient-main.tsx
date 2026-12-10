import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { RecipientApp } from "@/recipient/RecipientApp";
import "@/index.css";

// The real recipient page, wired to an in-browser fake (./recipient-net).
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <RecipientApp share={{ id: "demo", name: "Holiday Photos", authenticated: false }} />
  </StrictMode>
);
