(() => {
  'use strict';

  const { escaped, icon } = window.Yamu;
  const code = '123456';
  const codeLifetime = 5 * 60 * 1000;
  const roles = {
    rider: {
      title: 'Sign in to yamu.taxi Rider',
      copy: 'Use your mobile number to book a taxi and see your rides.',
      accounts: [{ id: 'rider-demo', name: 'Amaya Perera', identity: '+94770000000', description: 'Rider' }],
    },
    driver: {
      title: 'Sign in to yamu.taxi Driver',
      copy: 'Open your driver account to manage trips and earnings.',
      accounts: [
        { id: 'DRV-01', name: 'Ravi Bandara', identity: '+94770000001', description: 'Badulla' },
        { id: 'DRV-02', name: 'Nimali Kumari', identity: '+94770000002', description: 'Ella' },
        { id: 'DRV-03', name: 'Nuwan Jayasinghe', identity: '+94770000003', description: 'Monaragala' },
      ],
    },
    dispatch: {
      title: 'Sign in to Dispatch',
      copy: 'Use your staff account to manage yamu.taxi operations in Uva.',
      accounts: [{
        id: 'dispatch-demo', name: 'Dispatch operator', identity: 'dispatch@yamu.example',
        password: 'yamu-dispatch-demo', description: 'Operations',
      }],
    },
  };

  function create(role, onChange) {
    const config = roles[role];
    const staff = role === 'dispatch';
    const storageKey = 'yamu-demo-sign-in-' + role;
    let accountId = '';
    try {
      accountId = sessionStorage.getItem(storageKey) || '';
    } catch {
      // Sign-in remains available for the current page when storage is disabled.
    }
    let pending = null;
    let host;

    const session = () => config.accounts.find((account) => account.id === accountId);

    function setSession(account) {
      accountId = account?.id || '';
      try {
        if (account) sessionStorage.setItem(storageKey, account.id);
        else sessionStorage.removeItem(storageKey);
      } catch {
        // Keep the in-memory session when the browser blocks storage.
      }
      pending = null;
      host?.replaceChildren();
      onChange();
    }

    function identityField(account) {
      const value = escaped(account?.identity || '');
      const identity = staff
        ? '<label>Email address<input name="identity" type="email" autocomplete="off" required placeholder="dispatch@yamu.example" value="' + value + '"></label>'
        : '<label>Mobile number<input name="identity" type="tel" autocomplete="off" required placeholder="+94 77 000 0000" value="' + value + '"></label>';
      const password = staff
        ? '<label>Password<input name="password" type="password" autocomplete="off" required placeholder="Enter the sample password"></label>'
        : '';
      return identity + password;
    }

    function sampleAccounts() {
      return '<div class="auth-samples"><p class="auth-sample-label">Demo accounts</p>' +
        config.accounts.map((account) => '<button type="button" class="auth-sample" data-account="' + account.id +
          '"><span><strong>' + account.name + '</strong><small>' + account.description + '</small></span>' +
          '<span class="auth-use">Use account ' + icon('arrow', 14) + '</span></button>').join('') + '</div>';
    }

    function mask(identity) {
      return staff ? identity : '+94 •• ••• ' + identity.slice(-4);
    }

    function paint({ focus, previous } = {}) {
      const verifying = Boolean(pending);
      const heading = verifying ? 'Enter verification code' : config.title;
      const description = verifying
        ? 'Confirm sign-in for ' + escaped(mask(pending.account.identity)) + '.'
        : config.copy;
      host.innerHTML = '<section class="auth-panel' + (staff ? ' auth-desktop' : ' phone-scroll') +
        '" aria-labelledby="auth-title"><div class="auth-art" aria-hidden="true"><span class="auth-art-badge">' +
        icon(staff ? 'shield' : role === 'driver' ? 'car' : 'pin', 22) +
        '</span><span class="auth-art-location">' + icon('pin', 13) + ' Uva Province</span></div>' +
        '<div class="auth-body"><p class="auth-eyebrow">Demo access <span>' + (verifying ? '02 / 02' : '01 / 02') +
        '</span></p><h2 id="auth-title">' + heading + '</h2><p class="auth-copy">' + description + '</p>' +
        '<form class="auth-form" novalidate>' +
        (verifying
          ? '<label>Verification code<input class="auth-code" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="6 digits" required></label>'
          : identityField(previous)) +
        '<p class="auth-error" role="alert" hidden></p><p class="auth-status" role="status" hidden></p>' +
        '<button class="auth-primary" type="submit">' + (verifying ? 'Verify and sign in' : 'Continue') +
        icon('arrow', 17) + '</button></form>' +
        (verifying
          ? '<div class="auth-code-hint"><span>Sample code</span><strong>' + code + '</strong></div>' +
            '<div class="auth-links"><button type="button" data-auth="back">Change ' + (staff ? 'account' : 'number') +
            '</button><button type="button" data-auth="resend">Resend code</button></div>'
          : sampleAccounts()) +
        '<p class="auth-footer">' + (verifying ? 'Verification is simulated in this browser.' : 'Use a sample account to explore the prototype.') +
        '</p></div></section>';

      const form = host.querySelector('.auth-form');
      form.addEventListener('submit', submit);
      form.addEventListener('input', () => {
        form.querySelector('.auth-error').hidden = true;
        form.querySelector('[aria-invalid]')?.removeAttribute('aria-invalid');
      });
      host.querySelectorAll('[data-account]').forEach((button) => {
        button.addEventListener('click', () => {
          const account = config.accounts.find((item) => item.id === button.dataset.account);
          form.elements.identity.value = account.identity;
          if (staff) form.elements.password.value = account.password;
          form.querySelector('.auth-error').hidden = true;
          form.querySelector('[aria-invalid]')?.removeAttribute('aria-invalid');
          form.querySelector('[type="submit"]').focus({ preventScroll: true });
        });
      });
      host.querySelector('[data-auth="back"]')?.addEventListener('click', () => {
        const previous = pending.account;
        pending = null;
        paint({ focus: 'identity', previous });
      });
      host.querySelector('[data-auth="resend"]')?.addEventListener('click', () => {
        pending.expiresAt = Date.now() + codeLifetime;
        form.elements.code.value = '';
        form.elements.code.removeAttribute('aria-invalid');
        form.querySelector('.auth-error').hidden = true;
        const status = form.querySelector('.auth-status');
        status.hidden = false;
        status.textContent = 'New sample code ready. Enter ' + code + '.';
        form.elements.code.focus();
      });
      if (focus) form.elements[focus].focus();
    }

    function submit(event) {
      event.preventDefault();
      event.stopPropagation();
      const form = event.currentTarget;
      function fail(field, message) {
        form.elements[field].setAttribute('aria-invalid', 'true');
        const error = form.querySelector('.auth-error');
        form.querySelector('.auth-status').hidden = true;
        error.hidden = false;
        error.textContent = message;
        form.elements[field].focus();
      }

      if (pending) {
        if (pending.expiresAt <= Date.now()) return fail('code', 'This code expired. Choose Resend code to try again.');
        if (form.elements.code.value.trim() !== code) return fail('code', 'Enter the six-digit sample code shown below.');
        setSession(pending.account);
        return;
      }

      const input = form.elements.identity.value.trim();
      const identity = staff ? input.toLowerCase() : input.replace(/[\s()-]/g, '').replace(/^0/, '+94');
      const account = config.accounts.find((item) => item.identity === identity);
      if (!account) return fail('identity', staff ? 'Choose the sample Dispatch account below.' : 'Choose a sample account or enter its mobile number.');
      if (staff && form.elements.password.value !== account.password) return fail('password', 'Enter the password for the sample Dispatch account.');

      pending = { account, expiresAt: Date.now() + codeLifetime };
      paint({ focus: 'code' });
    }

    return {
      session,
      show(container) {
        host = container;
        if (!host.querySelector('.auth-panel')) paint();
      },
      signOut() { setSession(null); },
    };
  }

  window.YamuAuth = { create };
})();
