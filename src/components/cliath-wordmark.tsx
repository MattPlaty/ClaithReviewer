import Image from "next/image";
import lilacWordmark from "./cliath-lilac.webp";

export function CliathWordmark() {
  return <Image className="wordmark-image" src={lilacWordmark} alt="Cliath" unoptimized />;
}
