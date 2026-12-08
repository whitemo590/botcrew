import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import "./styles.css";
import "./avatar.css";

const rootElement = document.getElementById("root");
if (rootElement === null) throw new Error("root element missing");

createRoot(rootElement).render(<App />);
