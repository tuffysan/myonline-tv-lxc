package ink.nilsson.myonlinetv

import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.KeyEvent
import android.view.View
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.SeekBar
import java.util.Locale
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.widget.doAfterTextChanged
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.okhttp.OkHttpDataSource
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import ink.nilsson.myonlinetv.databinding.ActivityPlayerBinding
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicLong
import kotlin.concurrent.thread

// Serialize live start/stop across Activities: the server permits one live session per user.
private object PlaybackWorker { val executor=Executors.newSingleThreadExecutor() }

@androidx.annotation.OptIn(UnstableApi::class)
class PlayerActivity : AppCompatActivity() {
    private lateinit var b:ActivityPlayerBinding
    private val api=MyOnlineApi()
    private var player:ExoPlayer?=null
    private lateinit var server:String
    private var providerId=""
    private var channelKey=""
    private var titleText=""
    private var vodUrl=""
    private var channels=emptyList<TvItem>()
    private var sessionId=""
    private val generation=AtomicLong()
    @Volatile private var active=false
    private val handler=Handler(Looper.getMainLooper())
    private var desiredPlay=true
    private var position=0L
    private var hasPlayed=false
    private var retryCount=0
    private var bufferingSince=0L
    private var starting=false
    private var failed=false
    private var picker:AlertDialog?=null
    private var dragging=false
    private val live get()=providerId.isNotBlank()&&channelKey.isNotBlank()

    override fun onCreate(savedInstanceState:Bundle?) {
        super.onCreate(savedInstanceState)
        b=ActivityPlayerBinding.inflate(layoutInflater);setContentView(b.root)
        server=intent.getStringExtra("server") ?: return finish()
        providerId=intent.getStringExtra("providerId").orEmpty()
        channelKey=intent.getStringExtra("channelKey").orEmpty()
        titleText=intent.getStringExtra("title").orEmpty()
        vodUrl=intent.getStringExtra("url").orEmpty()
        if(!live&&vodUrl.isBlank())return finish()
        b.playerTitle.text=titleText
        for(v in listOf(b.previousButton,b.channelsButton,b.nextButton))v.visibility=if(live)View.VISIBLE else View.GONE
        for(v in listOf(b.rewindButton,b.forwardButton))v.visibility=if(live)View.GONE else View.VISIBLE
        b.previousButton.setOnClickListener{step(-1)}
        b.nextButton.setOnClickListener{step(1)}
        b.channelsButton.setOnClickListener{openPicker()}
        b.rewindButton.setOnClickListener{seek(-10_000)}
        b.forwardButton.setOnClickListener{seek(10_000)}
        b.playPauseButton.setOnClickListener{togglePlay()}
        b.stopButton.setOnClickListener{finishPlayback()}
        b.retryButton.setOnClickListener{retryCount=0;desiredPlay=true;startCurrent()}
        b.seekRow.visibility=if(live)View.GONE else View.VISIBLE
        b.positionBar.setOnSeekBarChangeListener(object:SeekBar.OnSeekBarChangeListener{
            override fun onStartTrackingTouch(bar:SeekBar){dragging=true;reveal()}
            override fun onStopTrackingTouch(bar:SeekBar){dragging=false;seekFraction(bar.progress)}
            override fun onProgressChanged(bar:SeekBar,progress:Int,fromUser:Boolean){if(fromUser){reveal();if(!dragging)seekFraction(progress)}}
        })
        b.playerView.isFocusable=true
        b.playPauseButton.requestFocus()
    }

    override fun onStart(){
        super.onStart()
        if(!::server.isInitialized||(!live&&vodUrl.isBlank()))return
        active=true
        val factory=OkHttpDataSource.Factory(ServerSession.mediaClient)
        val load=DefaultLoadControl.Builder()
            .setBufferDurationsMs(if(live)6000 else 15000,if(live)24000 else 45000,1200,3000)
            .build()
        player=ExoPlayer.Builder(this).setLoadControl(load)
            .setMediaSourceFactory(DefaultMediaSourceFactory(factory)).build().also{p->
                b.playerView.player=p
                p.addListener(object:Player.Listener{
                    override fun onPlaybackStateChanged(state:Int){
                        if(state==Player.STATE_READY){hasPlayed=true;bufferingSince=0;starting=false;failed=false}
                        if(state==Player.STATE_BUFFERING&&bufferingSince==0L)bufferingSince=SystemClock.elapsedRealtime()
                        if(state!=Player.STATE_BUFFERING)bufferingSince=0
                        if(state==Player.STATE_ENDED){desiredPlay=false;reveal()}
                        updateStatus()
                    }
                    override fun onIsPlayingChanged(isPlaying:Boolean){updateStatus();if(isPlaying)reveal() }
                    override fun onPlayerError(error:PlaybackException){
                        if(!active)return
                        if(live&&hasPlayed&&desiredPlay&&retryCount<1){retryCount++;startCurrent();return}
                        failed=true;starting=false;reveal();updateStatus()
                    }
                })
            }
        if(live)loadChannels()
        startCurrent()
        handler.post(ticker)
    }
    private fun loadChannels(){
        val origin=server;val source=providerId
        thread {
            val result=runCatching{api.visibleChannels(origin,source)}
            runOnUiThread{
                if(active&&providerId==source){
                    channels=result.getOrDefault(emptyList())
                    for(v in listOf(b.previousButton,b.nextButton,b.channelsButton))v.isEnabled=channels.isNotEmpty()
                }
            }
        }
    }

    /** Invalidate pending requests, stop old session before starting new, and release late arrivals. */
    private fun startCurrent(){
        if(!active)return
        val p=player?:return
        val request=generation.incrementAndGet()
        val old=sessionId;sessionId=""
        p.stop();p.clearMediaItems()
        starting=true;failed=false;hasPlayed=false;bufferingSince=0
        b.playerTitle.text=titleText;reveal();updateStatus()
        if(!live){
            try{
                val url=api.absolute(server,vodUrl)
                p.setMediaItem(MediaItem.fromUri(url),position)
                p.prepare();p.playWhenReady=desiredPlay
            }catch(e:Exception){failed=true;starting=false;updateStatus()}
            return
        }
        val origin=server;val source=providerId;val key=channelKey
        PlaybackWorker.executor.execute {
            if(old.isNotBlank())runCatching{api.stopLive(origin,old)}
            if(!active||generation.get()!=request)return@execute
            try{
                val stream=api.awaitLive(origin,source,key){active&&generation.get()==request}
                runOnUiThread{
                    if(active&&generation.get()==request&&player!=null){
                        sessionId=stream.sessionId
                        player?.setMediaItem(MediaItem.Builder().setUri(stream.url).setMimeType(MimeTypes.APPLICATION_M3U8).build())
                        player?.prepare();player?.playWhenReady=desiredPlay
                    }else PlaybackWorker.executor.execute{runCatching{api.stopLive(origin,stream.sessionId)}}
                }
            }catch(e:Exception){
                runOnUiThread{if(active&&generation.get()==request){starting=false;failed=true;reveal();updateStatus()}}
            }
        }
    }
    private fun tune(row:TvItem){
        picker?.dismiss()
        if(row.key==channelKey&&!failed)return
        channelKey=row.key;titleText=row.title;desiredPlay=true;retryCount=0;position=0
        startCurrent()
    }
    private fun step(delta:Int){
        GuideModel.step(channels,channelKey,delta)?.let(::tune)
    }
    private fun seekFraction(progress:Int){
        val p=player?:return
        if(!live&&p.isCurrentMediaItemSeekable&&p.duration>0)p.seekTo(p.duration*progress/1000L)
    }
    private fun clock(ms:Long):String {
        val sec=ms.coerceAtLeast(0)/1000
        return String.format(Locale.ROOT,"%02d:%02d:%02d",sec/3600,(sec/60)%60,sec%60)
    }
    private fun seek(delta:Long){
        val p=player?:return
        if(!live&&p.isCurrentMediaItemSeekable)p.seekTo((p.currentPosition+delta).coerceIn(0L,p.duration.takeIf{it>0}?:Long.MAX_VALUE))
        reveal()
    }
    private fun togglePlay(){
        if(failed){retryCount=0;desiredPlay=true;startCurrent();return}
        desiredPlay=!desiredPlay
        player?.playWhenReady=desiredPlay
        reveal();updateStatus()
    }
    private fun updateStatus(){
        if(!::b.isInitialized)return
        val p=player
        val buffer=(p?.totalBufferedDuration?:0L).coerceAtLeast(0)/1000
        b.playPauseButton.text=if(desiredPlay)"Pause" else "Play"
        b.retryButton.visibility=if(failed)View.VISIBLE else View.GONE
        if(!live&&p!=null){
            val duration=p.duration.takeIf{it>0}?:0L
            b.positionBar.isEnabled=p.isCurrentMediaItemSeekable&&duration>0
            if(!dragging)b.positionBar.progress=if(duration>0)(p.currentPosition*1000L/duration).toInt().coerceIn(0,1000) else 0
            b.positionText.text="${clock(p.currentPosition)} / ${clock(duration)}"
        }
        b.playerStatus.text=when{
            failed->"Playback unavailable · Try again or choose another channel"
            starting->"Starting… · ${buffer}s buffered"
            p?.playbackState==Player.STATE_BUFFERING->"Buffering… · ${buffer}s buffered"
            p?.playbackState==Player.STATE_ENDED->"Finished"
            !desiredPlay->"Paused · ${buffer}s buffered"
            else->"${buffer}s buffered"
        }
    }
    private val ticker=object:Runnable{
        override fun run(){
            if(!active)return
            updateStatus()
            if(live&&hasPlayed&&desiredPlay&&bufferingSince>0&&SystemClock.elapsedRealtime()-bufferingSince>12000&&retryCount<1){
                retryCount++;startCurrent()
            }
            handler.postDelayed(this,1000)
        }
    }
    private val hide=Runnable{
        if(player?.isPlaying==true&&picker?.isShowing!=true&&!failed){
            b.playerView.requestFocus();b.controls.visibility=View.GONE
        }
    }
    private fun reveal(){
        if(!active)return
        b.controls.visibility=View.VISIBLE
        handler.removeCallbacks(hide);handler.postDelayed(hide,6500)
    }
    private fun openPicker(){
        if(channels.isEmpty()){b.playerStatus.text="Channel list unavailable. Return to Live TV to reload.";return}
        val container=LinearLayout(this).apply{orientation=LinearLayout.VERTICAL;setPadding(24,8,24,8)}
        val input=EditText(this).apply{hint="Search channels";isSingleLine=true}
        val list=RecyclerView(this).apply{layoutManager=LinearLayoutManager(this@PlayerActivity)}
        val rows=TvItemAdapter { tune(it) }
        list.adapter=rows
        val height=(resources.displayMetrics.heightPixels*0.52).toInt()
        container.addView(input);container.addView(list,LinearLayout.LayoutParams(-1,height))
        val currentIndex=channels.indexOfFirst{it.key==channelKey}.coerceAtLeast(0)
        rows.replace(channels)
        input.doAfterTextChanged{q->rows.replace(channels.filter{GuideModel.matches(it,q.toString())})}
        picker=AlertDialog.Builder(this).setTitle("Choose channel").setView(container).setNegativeButton("Cancel",null).create()
        picker?.setOnDismissListener{picker=null;reveal();b.channelsButton.requestFocus()}
        picker?.show();list.post{list.scrollToPosition(currentIndex);list.requestFocus()}
    }
    override fun dispatchKeyEvent(event:KeyEvent):Boolean{
        if(active&&event.action==KeyEvent.ACTION_DOWN){
            when(event.keyCode){
                KeyEvent.KEYCODE_MEDIA_STOP->{finishPlayback();return true}
                KeyEvent.KEYCODE_CHANNEL_UP,KeyEvent.KEYCODE_MEDIA_NEXT->if(live){step(1);return true}
                KeyEvent.KEYCODE_CHANNEL_DOWN,KeyEvent.KEYCODE_MEDIA_PREVIOUS->if(live){step(-1);return true}
                KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE->{togglePlay();return true}
                KeyEvent.KEYCODE_MEDIA_PLAY->{desiredPlay=true;player?.playWhenReady=true;reveal();return true}
                KeyEvent.KEYCODE_MEDIA_PAUSE->{desiredPlay=false;player?.pause();reveal();return true}
                KeyEvent.KEYCODE_DPAD_CENTER,KeyEvent.KEYCODE_ENTER,KeyEvent.KEYCODE_DPAD_UP,KeyEvent.KEYCODE_DPAD_DOWN,KeyEvent.KEYCODE_DPAD_LEFT,KeyEvent.KEYCODE_DPAD_RIGHT->{
                    if(b.controls.visibility!=View.VISIBLE){reveal();b.playPauseButton.requestFocus();return true}
                    reveal()
                }
            }
        }
        return super.dispatchKeyEvent(event)
    }
    private fun finishPlayback(){
        desiredPlay=false;player?.stop();finish()
    }
    override fun onStop(){
        active=false;generation.incrementAndGet()
        picker?.dismiss();handler.removeCallbacksAndMessages(null)
        if(!live)position=player?.currentPosition?:position
        val old=sessionId;sessionId=""
        b.playerView.player=null;player?.release();player=null
        if(old.isNotBlank()&&::server.isInitialized){
            val origin=server
            PlaybackWorker.executor.execute{runCatching{api.stopLive(origin,old)}}
        }
        super.onStop()
    }
}
