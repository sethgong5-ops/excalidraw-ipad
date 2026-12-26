import { Excalidraw } from "@excalidraw/excalidraw";
import "@excalidraw/excalidraw/index.css";
import { useEffect, useMemo } from "react";

import { createAutosave, loadScene } from "./storage";
import { connectExcalidraw } from "./touchNav";

const langCode = navigator.language.toLowerCase().startsWith("zh")
  ? "zh-CN"
  : "en";

export default function App() {
  const autosave = useMemo(() => createAutosave(), []);
  useEffect(() => () => void autosave.dispose(), [autosave]);

  return (
    <div style={{ height: "100%" }}>
      <Excalidraw
        onExcalidrawAPI={connectExcalidraw}
        // 打开时读回上次的画，交给 Excalidraw 当起始内容
        initialData={loadScene}
        onChange={autosave.onChange}
        langCode={langCode}
      />
    </div>
  );
}
