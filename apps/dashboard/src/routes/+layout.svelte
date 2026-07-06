<script lang="ts">
  import '../app.css';

  // Svelte 5: page content is passed as a `children` snippet.
  let { children } = $props();
</script>

<header class="site-header">
  <div class="bar">
    <a class="brand" href="/">
      Finn<span>ever</span>
      <small>Agent Portal</small>
    </a>
    <nav>
      <a href="/">Inbox</a>
      <a href="/">Analytics</a>
      <a href="/">Listings</a>
    </nav>
  </div>
</header>

<main class="container">
  {@render children()}
</main>
