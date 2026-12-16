import { useCallback, useState } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import { useToast } from '@/hooks/use-toast';
import { useLeagueActions } from '@/hooks/useLeagues';
import { refreshPublicPlayAccess, usePublicPlayAccess } from '@/hooks/usePublicPlayAvailable';
import { useSignInPrompt } from '@/components/play/SignInPrompt';
import { PublicNameForm } from '@/components/play/PublicNameForm';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';

/**
 * The "Request to Join" button's behaviour, shared by the Public leagues list and the league page:
 * a signed-out visitor is asked to sign in (and brought back to `returnTo`), someone without a public name is asked to
 * choose one first, and everyone else sends the request with one tap. The league admin decides. The database has the
 * final say and its plain-English reason (full, blocked, asked too many times today...) is shown in a notice.
 * Render `prompt` once, anywhere in the component.
 */
export function useRequestToJoinLeague(returnTo: string, onRequested: (leagueId: string) => void) {
  const { user } = useAuth();
  const { toast } = useToast();
  const access = usePublicPlayAccess();
  const { requestToJoinPublicLeague, cancelJoinRequest } = useLeagueActions();
  const { ask, prompt: signInPrompt } = useSignInPrompt();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [nameFor, setNameFor] = useState<string | null>(null);

  const run = useCallback(
    async (leagueId: string) => {
      setBusyId(leagueId);
      const result = await requestToJoinPublicLeague(leagueId);
      setBusyId(null);
      if (result.ok) {
        toast({ title: 'Request sent', description: 'The league admin will see it. You will get a notice if they let you in.' });
        onRequested(leagueId);
        return;
      }
      toast({ title: "Couldn't send your request", description: result.error, variant: 'destructive' });
    },
    // requestToJoinPublicLeague is recreated on every render but only closes over supabase
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [onRequested, toast],
  );

  const request = useCallback(
    (leagueId: string) => {
      if (!user) {
        ask({ reason: 'league', returnTo });
        return;
      }
      // Only once the database has told us there is no name; before that, let the request itself decide.
      if (access.ready && !access.hasName) {
        setNameFor(leagueId);
        return;
      }
      void run(leagueId);
    },
    [user, ask, returnTo, access.ready, access.hasName, run],
  );

  /** Take back a request that is still waiting. */
  const cancel = useCallback(
    async (leagueId: string) => {
      setBusyId(leagueId);
      const result = await cancelJoinRequest(leagueId);
      setBusyId(null);
      if (result.ok) {
        onRequested(leagueId);
        return;
      }
      toast({ title: "Couldn't cancel your request", description: result.error, variant: 'destructive' });
    },
    // cancelJoinRequest is recreated on every render but only closes over supabase
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [onRequested, toast],
  );

  const prompt = (
    <>
      {signInPrompt}
      <Dialog open={nameFor !== null} onOpenChange={(open) => !open && setNameFor(null)}>
        <DialogContent className="border-[#49474B] bg-[#0E0E0F] text-white sm:max-w-[600px]">
          <DialogHeader>
            <DialogTitle className="font-brockmann">Choose a public name to ask to join</DialogTitle>
            <DialogDescription className="font-brockmann text-sm text-[#BDC3C2]">
              A public league shows its members by this name and photo, and the admin sees it with your request. It is
              never your email.
            </DialogDescription>
          </DialogHeader>
          <PublicNameForm
            reason={access.nameReason}
            onCancel={() => setNameFor(null)}
            onSaved={() => {
              const id = nameFor;
              refreshPublicPlayAccess();
              setNameFor(null);
              if (id) void run(id);
            }}
          />
        </DialogContent>
      </Dialog>
    </>
  );

  return { request, cancel, busyId, prompt };
}
