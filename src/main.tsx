import React from "react";
import { createRoot } from "react-dom/client";
import App from "./app/App";
import "./styles/index.css";
import "./styles/quick-meeting.css";
import { removeBrokenPrototypeState } from "./app/utils/prototypeCleanup";

removeBrokenPrototypeState();

const rootElement = document.getElementById("root");

if (!rootElement) {
  throw new Error("Application root element was not found.");
}

createRoot(rootElement).render(<App />);
