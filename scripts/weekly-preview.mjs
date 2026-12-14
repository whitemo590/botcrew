import {build} from "esbuild";
import {writeFile} from "node:fs/promises";
const {outputFiles}=await build({
 stdin:{contents:'import {createRoot} from "react-dom/client";import {Today} from "./apps/web/src/components/Today.tsx";createRoot(document.getElementById("root")).render(<Today/>);',resolveDir:process.cwd(),loader:"tsx"},
 bundle:true,jsx:"automatic",minify:true,outfile:"preview.js",write:false
});
const get=ext=>outputFiles.find(x=>x.path.endsWith(ext)).text;
await writeFile("weekly-preview.html",'<html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>BotCrew · 今天</title><style>'+get(".css")+'</style><div id="root"></div><script>'+get(".js").replaceAll("</script","<\\/script")+'</script></html>');
