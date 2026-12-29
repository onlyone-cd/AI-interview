import {writeFile} from "node:fs/promises";
import {synthesize} from "../speech.mjs";
import {lines} from "../public/opening.js";

for(const [id,text] of Object.entries(lines)){
  if(process.argv[2] && process.argv[2]!==id)continue;
  const {buffer,mime}=await synthesize({text});
  if(mime!=="audio/mpeg" || !buffer?.length)throw Error("请使用 MP3 输出格式的语音服务");
  await writeFile(new URL("../public/opening-"+id+".mp3",import.meta.url),buffer);
  console.log(id,buffer.length);
}
