"""Apply the quiz-only changes to a fresh copy of MacServer's generation v22."""
import hashlib
import pathlib
import shutil
import sys

stage = pathlib.Path(sys.argv[1])
source = stage / "worker/index.ts"
if source.is_symlink() or hashlib.sha256(source.read_bytes()).hexdigest() != "2dfdc477aaa213aa049d124cb31ca6a8b0db6952dd18d16ee28cd3aad05ec065":
    raise SystemExit("Expected an unmodified copy of generation v22.")
root = pathlib.Path(__file__).resolve().parents[1]
if source.resolve() == (root / "worker/index.ts").resolve() or (stage / ".env").exists():
    raise SystemExit("Use a new inactive staging directory without credentials.")
text = source.read_text()
def edit(before, after):
    global text
    if text.count(before) != 1:
        raise SystemExit("Unexpected generation worker source.")
    text = text.replace(before, after)

text = 'import { retrievalDefects, retrievalGuidance } from "./retrieval";\n' + text
edit('    else if(targets&&previousPack){',r'''    else if(previousPack && repair.startsWith("Quiz retrieval:")){
      const patch=await codex("Repair only the quiz. Keep good items and cite the supplied source IDs.\\n"+retrievalGuidance+
        "\\nSOURCE DATA:\\n"+data+"\\nQUIZ:\\n"+JSON.stringify(previousPack.quiz)+"\\nREPAIR NOTES:\\n"+repair,
        studySchema.pick({quiz:true}),dir,`quiz-repair-${attempt}`);
      draft={...previousPack,quiz:patch.quiz};
    }
    else if(targets&&previousPack){''')
edit('studyPrompt+context',r'studyPrompt+"\\n"+retrievalGuidance+context')
edit('      validateStudy(pack,sources);',r'''      validateStudy(pack,sources);
      const issues=retrievalDefects(pack.quiz);
      if(issues.length)throw new Error("Quiz retrieval: "+issues.join("\\n"));''')
edit('Verify the correct quiz answer AND', '${retrievalGuidance} Verify the correct quiz answer AND')
for relative in ("worker/retrieval.ts", "tests/retrieval.test.ts"):
    shutil.copyfile(root / relative, stage / relative)
source.write_text(text)
print("Staged generation v22 + retrieval", hashlib.sha256(source.read_bytes()).hexdigest())
