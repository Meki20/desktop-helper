import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import App from "./App.tsx";
import NotificationWindow from "./NotificationWindow.tsx";

const params = new URLSearchParams(window.location.search);
const isNotifications = params.get("window") === "notifications";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {isNotifications ? <NotificationWindow /> : <App />}
  </StrictMode>
);
