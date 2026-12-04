import "./style.css";
import Alpine from "alpinejs";
import { createPresenterApp } from "./presenter.ts";

Alpine.data("presenterApp", createPresenterApp);
Alpine.start();
