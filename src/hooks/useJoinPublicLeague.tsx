import { useCallback, useState } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import { useToast } from '@/hooks/use-toast';
import { useLeagueActions } from '@/hooks/useLeagues';
import { refreshPublicPlayAccess, usePublicPlayAccess } from '@/hooks/usePublicPlayAvailable';
import { useSignInPrompt } from '@/components/play/SignInPrompt';
import { PublicNameForm } from '@/components/play/PublicNameForm';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';

/**
 * The "Join League" button's behaviour, shared by the Public leagues list and the league page:
 * a signed-out visitor is asked to sign in (and brought back to `returnTo`), someone without a public name is asked to
 * choose one first, and everyone else joins with one tap. The database has the final say and its plain-English
 * reason (full, blocked, too many joins today...) is shown in a notice.
 * Render `prompt` once, anywhere in the component.
 */
export function useJoinPublicLeague(returnTo: string, onJoined: (leagueId: string) => void) {
  const { user } = useAuth();
  const { toast } = useToast();
  const access = usePublicPlayAccess();
  const { joinPublicLeague } = useLeagueActions();
  const { ask, prompt: signInPrompt } = useSignInPrompt();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [nameFor, setNameFor] = useState<string | null>(null);

  const run = useCallback(
    async (leagueId: string) => {
      setBusyId(leagueId);
      const result = await joinPublicLeague(leagueId);
      setBusyId(null);
      if (result.ok) {
        onJoined(leagueId);
        return;
      }
      toast({ title: "Couldn't join this league", description: result.error, variant: 'destructive' });
    },
    // joinPublicLeague is recreated on every render but only closes over supabase
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [onJoined, toast],
  );

  const join = useCallback(
    (leagueId: string) => {
      if (!user) {
        ask({ reason: 'league', returnTo });
        return;
      }
      // Only once the database has told us there is no name; before that, let the join itself decide.
      if (access.ready && !access.hasName) {
        setNameFor(leagueId);
        return;
      }
      void run(leagueId);
    },
    [user, ask, returnTo, access.ready, access.hasName, run],
  );

  const prompt = (
    <>
      {signInPrompt}
      <Dialog open={nameFor !== null} onOpenChange={(open) => !open && setNameFor(null)}>
        <DialogContent className="border-[#49474B] bg-[#0E0E0F] text-white sm:max-w-[600px]">
          <DialogHeader>
            <DialogTitle className="font-brockmann">Choose a public name to join</DialogTitle>
            <DialogDescription className="font-brockmann text-sm text-[#BDC3C2]">
              A public league shows its members by this name and photo. It is never your email.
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

  return { join, busyId, prompt };
}
