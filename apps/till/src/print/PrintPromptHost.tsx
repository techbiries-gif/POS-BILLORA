import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { ReceiptPreview } from '../ui/ReceiptPreview';
import { printPrompts, usePrintFault, usePrintPrompt, type PrintPrompts } from './printPrompts';
import './printPrompts.css';

/**
 * Mount once in the shell (next to <SupervisorHost/>): shows the printer fault banner and the pending
 * print question ("Did invoice N print?", the hub resolve choice, or a queued-receipt preview).
 */
export function PrintPromptHost({
  prompts = printPrompts,
}: {
  prompts?: PrintPrompts;
}): React.ReactElement | null {
  const prompt = usePrintPrompt(prompts);
  const fault = usePrintFault(prompts);
  return (
    <>
      {fault !== null ? (
        <div role="alert" className="print-fault">
          <span>{fault}</span>
          <Button onClick={() => prompts.ui.fault(null)}>Dismiss</Button>
        </div>
      ) : null}
      {prompt?.kind === 'printed' ? (
        <Dialog
          key={prompt.id}
          title={`Did invoice ${prompt.documentNo} print?`}
          onClose={() => undefined}
        >
          <p className="print-prompt__text">
            The printer may have printed only part of it. Check the paper before you answer.
          </p>
          <div className="print-prompt__actions">
            <Button variant="primary" size="xl" onClick={() => prompt.resolve(true)}>
              Yes, it printed
            </Button>
            <Button size="xl" onClick={() => prompt.resolve(false)}>
              No — print a REPRINT
            </Button>
          </div>
        </Dialog>
      ) : null}
      {prompt?.kind === 'resolve' ? (
        <Dialog
          key={prompt.id}
          title={`Settle print of ${prompt.documentNo}`}
          onClose={() => prompt.resolve(null)}
        >
          <p className="print-prompt__text">
            The printer may have printed part of this document. A supervisor decides.
          </p>
          <div className="print-prompt__actions">
            {prompt.noSale ? (
              <>
                <Button variant="primary" size="xl" onClick={() => prompt.resolve('mark_done')}>
                  It printed — mark done
                </Button>
                <Button size="xl" onClick={() => prompt.resolve('not_printed')}>
                  No, it didn&apos;t print
                </Button>
              </>
            ) : (
              <>
                <Button variant="primary" size="xl" onClick={() => prompt.resolve('reprint')}>
                  Reprint
                </Button>
                <Button size="xl" onClick={() => prompt.resolve('mark_done')}>
                  It printed — mark done
                </Button>
              </>
            )}
            <Button onClick={() => prompt.resolve(null)}>Decide later</Button>
          </div>
        </Dialog>
      ) : null}
      {prompt?.kind === 'preview' ? (
        <Dialog key={prompt.id} title="Not printed — queued" onClose={() => prompt.resolve()}>
          <p className="print-prompt__text">
            {prompt.title}. It prints when the printer is reachable.
          </p>
          <ReceiptPreview doc={prompt.doc} width={prompt.width} />
          <div className="print-prompt__actions">
            <Button variant="primary" onClick={() => prompt.resolve()}>
              Done
            </Button>
          </div>
        </Dialog>
      ) : null}
    </>
  );
}
