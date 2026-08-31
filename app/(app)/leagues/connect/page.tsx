import { redirect } from "next/navigation";

// ESPN is the only platform users can newly connect through — this route
// stays only in case anything still links to the old platform-picker URL.
export default function ChoosePlatformPage() {
  redirect("/leagues/connect/espn");
}
