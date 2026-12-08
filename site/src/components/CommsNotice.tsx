/** Shown on the registration page: registering does not subscribe anyone to email. */
export default function CommsNotice() {
  return (
    <aside className="notice" role="note">
      <strong>Email is opt-in.</strong> Registering only sends the emails your account needs, such as
      verification codes and password resets. To receive ObservatoryGrid updates and news, opt in from your
      profile after you register. You can change your choice at any time.
    </aside>
  );
}
