import { Workflow } from "./Workflow";
import { InstructionsList } from "~/components/instructions/InstructionsList";

export default function Instructions() {
  return (
    <Workflow>
      <InstructionsList />
    </Workflow>
  );
}
