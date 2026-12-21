import { Workflow } from "./Workflow";
import { InstructionSetView } from "~/components/instructions/InstructionSetView";

export default function InstructionSet({ id }: { id: string }) {
  return (
    <Workflow>
      <InstructionSetView id={id} />
    </Workflow>
  );
}
