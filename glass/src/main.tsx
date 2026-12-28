import { createRoot } from "react-dom/client";
import { GlassSurfaceProvider, setGlassTempo } from "@/components/liquid-glass";
import { connect, fatal } from "./client";
import { Shell } from "./shell";
import "./style.css";

setGlassTempo("quick");
connect(()=>{
  const root=createRoot(document.getElementById("root")!,{onUncaughtError:fatal});
  root.render(<GlassSurfaceProvider surface="hybrid"><Shell/></GlassSurfaceProvider>);
});
